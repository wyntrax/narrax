import {z} from 'zod';
import bs58 from 'bs58';
import {isSolanaAddress} from '@narra/shared';

const SPL_TOKEN_PROGRAM='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const PROGRAMS=[SPL_TOKEN_PROGRAM,'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
export const HOLDER_RPC_LIMITS={maxBytes:8*1024*1024,maxAccounts:20_000,timeoutMs:15000,maxAgeMs:5*60_000,minIntervalMs:500} as const;
const Slot=z.number().int().nonnegative().safe();
const Account=z.object({owner:z.string(),executable:z.literal(false),data:z.tuple([z.string(),z.literal('base64')])});
const Mint=z.object({context:z.object({slot:Slot}),value:Account.nullable()});
const AccountEntry=z.object({pubkey:z.string(),account:Account});
const Accounts=z.object({context:z.object({slot:Slot}),value:z.array(AccountEntry).max(HOLDER_RPC_LIMITS.maxAccounts)});
const AccountsV2=z.object({
 context:z.object({slot:Slot}).optional(),
 accounts:z.array(AccountEntry).max(HOLDER_RPC_LIMITS.maxAccounts),
 paginationKey:z.string().nullable().optional(),
});
const LargestAccounts=z.object({context:z.object({slot:Slot}),value:z.array(z.object({address:z.string(),amount:z.string().regex(/^\d+$/)}))});
export type HolderRpcEndpoint='primary'|'fallback';
export type HolderRpcResult=({ok:true;mint:string;holders:number;top10Pct:number;sourceAt:Date;slot:number;accounts:number;program:string}|{ok:false;reason:'RATE_LIMITED'|'UNAVAILABLE'|'INVALID_OR_INCOMPLETE'|'STALE'|'TOO_LARGE'})&{endpoint?:HolderRpcEndpoint;failedOver?:boolean};
export interface HolderRpcSource{
 get(mint:string):Promise<HolderRpcResult>;
 /** Fast finalized top-20 fallback for oversized mints where full getProgramAccounts cannot complete. */
 getLargestAccountsFallback?(mint:string,observedHolders:number):Promise<HolderRpcResult>;
 /** Present only on a failover source: the primary endpoint is skipped until this ISO time. */
 primaryCooldownUntil?():string|null;
}

/** Token-2022 keeps withheld transfer fees in the mint, outside every token account, yet inside supply. */
function mintWithheld(raw:Buffer):bigint{
 if(raw.length<=166)return 0n;
 let off=166;
 while(off+4<=raw.length){
  const type=raw.readUInt16LE(off),len=raw.readUInt16LE(off+2);
  if(off+4+len>raw.length)break;
  // TransferFeeConfig: config authority (32), withdraw authority (32), withheld amount (8).
  if(type===1&&len>=72)return raw.readBigUInt64LE(off+4+64);
  off+=4+len;
 }
 return 0n;
}

/** Complete, bounded finalized account enumeration. No indexed-provider retrieval timestamp is used as evidence. */
export function makeHolderRpcSource(url:string,opts:{fetch?:typeof fetch;now?:()=>Date;timeoutMs?:number;minIntervalMs?:number;/** Use Helius paginated getProgramAccountsV2 (1 credit/page) with automatic fallback. */useV2?:boolean}={}):HolderRpcSource{
 let nextReadAt=0;
 return {async get(mint){
  if(!isSolanaAddress(mint))return {ok:false,reason:'INVALID_OR_INCOMPLETE'};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),opts.timeoutMs??HOLDER_RPC_LIMITS.timeoutMs);
  let id=0,reason:Extract<HolderRpcResult,{ok:false}>['reason']='UNAVAILABLE';
  const invalid=()=>{reason='INVALID_OR_INCOMPLETE';throw Error('invalid holder evidence');};
  const call=async(method:string,params:unknown[])=>{
   const wait=Math.max(0,nextReadAt-Date.now());
   if(wait)await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(delay);reject(Error('deadline'));};
    const delay=setTimeout(()=>{controller.signal.removeEventListener('abort',abort);resolve();},wait);
    controller.signal.addEventListener('abort',abort,{once:true});
    if(controller.signal.aborted)abort();
   });
   controller.signal.throwIfAborted();nextReadAt=Date.now()+(opts.minIntervalMs??HOLDER_RPC_LIMITS.minIntervalMs);
   const requestId=++id;
   const res=await (opts.fetch??fetch)(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params}),signal:controller.signal});
   if(res.status===429){reason='RATE_LIMITED';await res.body?.cancel();throw Error('throttled');}
   if(!res.ok||!res.body){await res.body?.cancel();throw Error('unavailable');}
   const reader=res.body.getReader();let size=0;const chunks:Uint8Array[]=[];
   try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>HOLDER_RPC_LIMITS.maxBytes){reason='TOO_LARGE';await reader.cancel();throw Error('oversize');}chunks.push(value);}}finally{reader.releaseLock();}
   const envelope=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(envelope.error){
    const code=envelope.error.code;
    if([429,-32429].includes(code))reason='RATE_LIMITED';
    // The provider's account-set cap is a query property, not an endpoint throttle.
    // Do not fail over or pause for it; back the token off as oversized.
    else if(code===-32600)reason='TOO_LARGE';
    const err=new Error('RPC unavailable') as Error&{rpcCode?:number};
    if(typeof code==='number')err.rpcCode=code;
    throw err;
   }
   if(envelope.id!==requestId||envelope.jsonrpc!=='2.0')invalid();
   return envelope.result;
  };
  try{
   const before=Mint.parse(await call('getAccountInfo',[mint,{encoding:'base64',commitment:'finalized'}]));
   if(!before.value||!PROGRAMS.includes(before.value.owner))invalid();
   const program=before.value!.owner,raw=Buffer.from(before.value!.data[0],'base64');
   if(raw.length<82||raw[45]!==1)invalid();
   const supply=raw.readBigUInt64LE(36),withheld=mintWithheld(raw);if(supply<=0n)invalid();
   // The SPL Token program has a very large account set. Providers reject a memcmp-only
   // scan with -32600 ("too many accounts requested"); a dataSize discriminator narrows
   // the index before the mint filter. Token-2022 accounts can carry extensions, so their
   // size is not fixed and the memcmp filter alone is used there.
   const filters=program===SPL_TOKEN_PROGRAM
    ? [{dataSize:165},{memcmp:{offset:0,bytes:mint}}]
    : [{memcmp:{offset:0,bytes:mint}}];
   // Do not pin minContextSlot to the mint read: the provider's scan index can lag that
   // slot by one and answer -32016 even though the data is current. The response reports
   // its own slot, which is checked against the mint read below.
   let scan:{context:{slot:number};value:z.infer<typeof AccountEntry>[]} | null = null;
   if(opts.useV2){
    try{
     const collected:z.infer<typeof AccountEntry>[]=[];
     let paginationKey:string|null|undefined=undefined;
     let scanSlot=before.context.slot;
     for(let page=0;page<8;page++){
      const pageRes=AccountsV2.parse(await call('getProgramAccountsV2',[program,{encoding:'base64',commitment:'finalized',withContext:true,filters,dataSlice:{offset:0,length:109},limit:5000,...(paginationKey?{paginationKey}:{}) }]));
      if(pageRes.context?.slot!=null)scanSlot=pageRes.context.slot;
      collected.push(...pageRes.accounts);
      if(collected.length>HOLDER_RPC_LIMITS.maxAccounts){reason='TOO_LARGE';throw Error('oversize');}
      paginationKey=pageRes.paginationKey;
      if(!paginationKey)break;
      if(page===7){reason='TOO_LARGE';throw Error('oversize');}
     }
     scan={context:{slot:scanSlot},value:collected};
    }catch(error){
     const code=(error as {rpcCode?:number}|null)?.rpcCode;
     if(code!==-32601)throw error;
     // Endpoint does not support getProgramAccountsV2; fall back cleanly to v1.
     reason='UNAVAILABLE';
    }
   }
   if(!scan){
    scan=Accounts.parse(await call('getProgramAccounts',[program,{encoding:'base64',commitment:'finalized',withContext:true,filters,dataSlice:{offset:0,length:109}}]));
   }
   // The provider's scan index can lag the mint read by a slot or two. Exact supply
   // reconciliation plus the block-time age gate below already bound correctness and
   // freshness, so an older scan slot is not by itself invalid.
   if(!scan.value.length)invalid();
   const owners=new Map<string,bigint>(),seen=new Set<string>();let total=0n;
   for(const row of scan.value){
    if(!isSolanaAddress(row.pubkey)||seen.has(row.pubkey)||row.account.owner!==program)invalid();seen.add(row.pubkey);
    const data=Buffer.from(row.account.data[0],'base64');
    if(data.length!==109||bs58.encode(data.subarray(0,32))!==mint||![1,2].includes(data[108]!))invalid();
    const balance=data.readBigUInt64LE(64),owner=bs58.encode(data.subarray(32,64));total+=balance;
    if(balance>0n){if(owner==='11111111111111111111111111111111')invalid();owners.set(owner,(owners.get(owner)??0n)+balance);}
   }
   // A truncated enumeration cannot be called complete; withheld fees are supply but are held by the mint.
   if(total+withheld!==supply||!owners.size)invalid();
   const after=Mint.parse(await call('getAccountInfo',[mint,{encoding:'base64',commitment:'finalized',minContextSlot:scan.context.slot}]));
   if(after.context.slot<scan.context.slot||after.value?.owner!==program||!Buffer.from(after.value.data[0],'base64').equals(raw))invalid();
   const seconds=z.number().int().nonnegative().safe().parse(await call('getBlockTime',[scan.context.slot]));
   const sourceAt=new Date(seconds*1000),now=(opts.now??(()=>new Date()))();
   if(!Number.isFinite(+sourceAt)||+sourceAt>+now||+now-+sourceAt>HOLDER_RPC_LIMITS.maxAgeMs)return {ok:false,reason:'STALE'};
   const top=[...owners.values()].sort((a,b)=>a>b?-1:a<b?1:0).slice(0,10).reduce((s,b)=>s+b,0n);
   return {ok:true,mint,holders:owners.size,top10Pct:Number((top*1_000_000n+supply-1n)/supply)/10_000,sourceAt,slot:scan.context.slot,accounts:scan.value.length,program};
  }catch(error){return {ok:false,reason:error instanceof z.ZodError?'INVALID_OR_INCOMPLETE':reason};}
  finally{clearTimeout(timer);}
 },
 async getLargestAccountsFallback(mint,observedHolders){
  if(!isSolanaAddress(mint)||!Number.isInteger(observedHolders)||observedHolders<50)return {ok:false,reason:'INVALID_OR_INCOMPLETE'};
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),opts.timeoutMs??HOLDER_RPC_LIMITS.timeoutMs);
  let id=0,reason:Extract<HolderRpcResult,{ok:false}>['reason']='UNAVAILABLE';
  const invalid=()=>{reason='INVALID_OR_INCOMPLETE';throw Error('invalid largest-account evidence');};
  const call=async(method:string,params:unknown[])=>{
   const wait=Math.max(0,nextReadAt-Date.now());
   if(wait)await new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(delay);reject(Error('deadline'));};
    const delay=setTimeout(()=>{controller.signal.removeEventListener('abort',abort);resolve();},wait);
    controller.signal.addEventListener('abort',abort,{once:true});
    if(controller.signal.aborted)abort();
   });
   controller.signal.throwIfAborted();nextReadAt=Date.now()+(opts.minIntervalMs??HOLDER_RPC_LIMITS.minIntervalMs);
   const requestId=++id;
   const res=await (opts.fetch??fetch)(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params}),signal:controller.signal});
   if(res.status===429){reason='RATE_LIMITED';await res.body?.cancel();throw Error('throttled');}
   if(!res.ok||!res.body){await res.body?.cancel();throw Error('unavailable');}
   const envelope=JSON.parse(await res.text());
   if(envelope.error){
    const code=envelope.error.code;
    if([429,-32429].includes(code))reason='RATE_LIMITED';
    throw Error('RPC unavailable');
   }
   if(envelope.id!==requestId||envelope.jsonrpc!=='2.0')invalid();
   return envelope.result;
  };
  try{
   const mintAcc=Mint.parse(await call('getAccountInfo',[mint,{encoding:'base64',commitment:'finalized'}]));
   if(!mintAcc.value||!PROGRAMS.includes(mintAcc.value.owner))invalid();
   const program=mintAcc.value!.owner,raw=Buffer.from(mintAcc.value!.data[0],'base64');
   if(raw.length<82||raw[45]!==1)invalid();
   const supply=raw.readBigUInt64LE(36);if(supply<=0n)invalid();
   const largest=LargestAccounts.parse(await call('getTokenLargestAccounts',[mint,{commitment:'finalized'}]));
   if(!largest.value.length)invalid();
   const top=largest.value.slice(0,10).reduce((s,row)=>s+BigInt(row.amount),0n);
   if(top>supply)invalid();
   const seconds=z.number().int().nonnegative().safe().parse(await call('getBlockTime',[largest.context.slot]));
   const sourceAt=new Date(seconds*1000),now=(opts.now??(()=>new Date()))();
   if(!Number.isFinite(+sourceAt)||+sourceAt>+now||+now-+sourceAt>HOLDER_RPC_LIMITS.maxAgeMs)return {ok:false,reason:'STALE'};
   return {ok:true,mint,holders:observedHolders,top10Pct:Number((top*1_000_000n+supply-1n)/supply)/10_000,sourceAt,slot:largest.context.slot,accounts:largest.value.length,program};
  }catch(error){return {ok:false,reason:error instanceof z.ZodError?'INVALID_OR_INCOMPLETE':reason};}
  finally{clearTimeout(timer);}
 }};
}
