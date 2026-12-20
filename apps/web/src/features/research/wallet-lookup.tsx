'use client';
import {useEffect,useState} from 'react';
import {useLocale} from 'next-intl';
import {Search,Sparkles} from 'lucide-react';
import * as Tabs from '@radix-ui/react-tabs';
import {isSolanaAddress} from '@narra/shared';
import {ApiError} from '@/lib/api';
import {Link} from '@/i18n/navigation';
import {useResearchQuery} from './session';
import {EmergingSchema,InstantWalletProfileSchema} from './wallet-research-contracts';
import {TokenIdentity} from './token-identity';
import {DataTable,Empty,Loading,Metrics,ResourceError,useFormat} from './ui';

const short=(addr:string)=>addr.length>12?`${addr.slice(0,4)}…${addr.slice(-4)}`:addr;
const signedUsd=(val:number,fmt:(v:number|null|undefined)=>string)=>`${val>0?'+':''}${fmt(val)}`;

const ARCHETYPE_LABELS:Record<string,{en:string;id:string}>={
 MEV_ARB_BOT:{en:'MEV / Arb Bot',id:'Bot MEV / Arb'},
 SMART_WHALE:{en:'Smart Whale',id:'Smart Whale'},
 ALPHA_TRADER:{en:'Alpha Trader',id:'Trader Alpha'},
 INSTITUTIONAL_VAULT:{en:'Institutional Vault',id:'Vault Institusi'},
 ACTIVE_DEX_TRADER:{en:'Active DEX Trader',id:'Trader DEX Aktif'},
 SOLANA_HOLDER:{en:'Solana Holder',id:'Holder Solana'},
 FRESH_WALLET:{en:'Fresh Wallet',id:'Wallet Baru'},
};

export function WalletLookupPanel({initialAddress}:{initialAddress?:string|null}){
 const isId=useLocale()==='id',f=useFormat();
 const [input,setInput]=useState(initialAddress??'');
 const [target,setTarget]=useState(initialAddress&&isSolanaAddress(initialAddress)?initialAddress:'');
 const [validationError,setValidationError]=useState<string|null>(null);

 useEffect(()=>{
  if(initialAddress&&isSolanaAddress(initialAddress)){
   setInput(initialAddress);
   setTarget(initialAddress);
   setValidationError(null);
  }
 },[initialAddress]);

 const emerging=useResearchQuery('smart-money/emerging',EmergingSchema,true,60000);
 const whales=emerging.data?.trendingWhales?.items??[];
 const query=useResearchQuery(
  target?`smart-money/lookup/${encodeURIComponent(target)}`:'smart-money/lookup/idle',
  InstantWalletProfileSchema,
  Boolean(target),
  60000,
 );

 const submit=(raw:string)=>{
  const clean=raw.trim();
  if(!clean)return;
  if(!isSolanaAddress(clean)){
   setValidationError(isId?'Masukkan alamat wallet Solana yang valid (base58).':'Enter a valid Solana wallet address (base58).');
   return;
  }
  setValidationError(null);
  setInput(clean);
  setTarget(clean);
 };

 const errorCode=query.error instanceof ApiError?query.error.code:'';

 return <div className="wl-panel">
  <form className="research-search" onSubmit={e=>{e.preventDefault();submit(input);}}>
   <label htmlFor="instant-wallet-input">{isId?'Inspeksi cepat wallet Solana':'Inspect any Solana wallet'}</label>
   <div>
    <input
     id="instant-wallet-input"
     type="search"
     maxLength={44}
     placeholder={isId?'Tempel alamat wallet Solana (tracked atau baru)…':'Paste any Solana wallet address (tracked or untracked)…'}
     value={input}
     onChange={e=>{setInput(e.target.value);if(validationError)setValidationError(null);}}
    />
    <button type="submit" className="research-control"><Search size={14} aria-hidden="true"/>{isId?'Periksa':'Lookup'}</button>
    {target&&<button type="button" className="research-control" onClick={()=>{setInput('');setTarget('');setValidationError(null);}}>{isId?'Hapus':'Clear'}</button>}
   </div>
   {validationError&&<p role="alert" className="wl-error">{validationError}</p>}
  </form>

  {whales.length>0&&<div className="wl-chips">
   <span className="wl-chips-label"><Sparkles size={13} aria-hidden="true"/>{isId?'Whale trending (CoinGecko):':'Trending whales (CoinGecko):'}</span>
   {whales.slice(0,5).map(w=><button key={w.address} type="button" className="research-control wl-chip-btn" onClick={()=>submit(w.address)}>
    <span>{w.poolSymbol}</span>
    <b className="rp-num">{signedUsd(w.realizedPnlUsd,f.usd)}</b>
   </button>)}
  </div>}

  {!target?<Empty body={isId?'Tempel alamat wallet Solana atau pilih whale trending di atas untuk melihat saldo, PnL terealisasi, skor, dan perdagangan terbaru secara instan.':'Paste any Solana wallet address or pick a trending whale above to inspect balances, realized PnL, archetype, and recent trades on demand.'}/>
   :query.isPending?<Loading/>
   :query.isError?(
    errorCode==='WALLET_LOOKUP_UNAVAILABLE'
     ?<div className="research-notice" role="status"><p>{isId?'Pencarian wallet instan membutuhkan CoinGecko Analyst API aktif di Admin → Runtime → Integrasi.':'Instant wallet lookup requires CoinGecko Analyst API to be enabled in Admin → Runtime → Integrations.'}</p></div>
     :<ResourceError error={query.error} retry={()=>void query.refetch()}/>
   ):(
    <div className="wl-result">
     <div className="wl-head">
      <div>
       <div className="wl-title-row">
        <h3><code>{short(query.data.address)}</code></h3>
        <span className="sm-chip">{isId?`Skor ${query.data.smartScore}`:`Score ${query.data.smartScore}`}</span>
        <span className={`sm-chip ${query.data.archetype==='MEV_ARB_BOT'?'sm-chip-neg':'sm-chip-quiet'}`}>{ARCHETYPE_LABELS[query.data.archetype]?.[isId?'id':'en']??query.data.archetype}</span>
        {query.data.tracked?.active&&<Link className="sm-chip sm-chip-pos" href={`/app/smart-money/${encodeURIComponent(query.data.address)}`}>{isId?'Dipantau':'Tracked'} ↗</Link>}
       </div>
       <small className="research-note">{query.data.address} · <a href={`https://solscan.io/account/${encodeURIComponent(query.data.address)}`} target="_blank" rel="noopener noreferrer">Solscan ↗</a>{query.data.cached?` · ${isId?'Cache 60 dtk':'Cached 60s'}`:''}</small>
      </div>
     </div>

     <Metrics items={[
      {label:isId?'Nilai portofolio':'Portfolio value',value:f.usd(query.data.totalValueUsd)},
      {label:isId?'PnL terealisasi':'Realized PnL',value:signedUsd(query.data.realizedPnlUsd,f.usd)},
      {label:isId?'PnL belum terealisasi':'Unrealized PnL',value:signedUsd(query.data.unrealizedPnlUsd,f.usd)},
      {label:isId?'Win rate':'Win rate',value:query.data.winRatePct!=null?`${f.number(query.data.winRatePct,1)}%`:(isId?'Tidak diketahui':'Unknown')},
      {label:isId?'Token diperdagangkan':'Tokens traded',value:f.number(query.data.totalTokensTraded,0)},
     ]}/>

     <Tabs.Root defaultValue="holdings" className="ws-tabs">
      <Tabs.List className="ws-tab-list" aria-label={isId?'Detail wallet instan':'Instant wallet details'}>
       <Tabs.Trigger className="ws-tab" value="holdings">{isId?'Kepemilikan':'Holdings'} ({query.data.holdings.length})</Tabs.Trigger>
       <Tabs.Trigger className="ws-tab" value="pnl">{isId?'PnL teratas':'Top PnL'} ({query.data.topPnlTokens.length})</Tabs.Trigger>
       <Tabs.Trigger className="ws-tab" value="trades">{isId?'Transaksi terbaru':'Recent trades'} ({query.data.recentTrades.length})</Tabs.Trigger>
      </Tabs.List>

      <Tabs.Content className="ws-tab-panel" value="holdings">
       {query.data.holdings.length?<DataTable
        caption={isId?'Kepemilikan wallet':'Wallet holdings'}
        headers={[isId?'Token':'Token',isId?'Saldo':'Balance',isId?'Harga':'Price',isId?'Nilai (USD)':'Value (USD)','24h']}
        rows={query.data.holdings.map(h=>({key:`${h.mint}-${h.tokenType}`,cells:[
         isSolanaAddress(h.mint)?<Link key="t" href={`/app/tokens/${encodeURIComponent(h.mint)}`}><TokenIdentity symbol={h.symbol} name={h.name} imageUrl={h.imageUrl} compact/></Link>:<TokenIdentity symbol={h.symbol} name={h.name} imageUrl={h.imageUrl} compact/>,
         f.number(h.balance,4),
         f.usd(h.priceUsd),
         f.usd(h.valueUsd),
         h.change24hPct!=null?`${h.change24hPct>0?'+':''}${f.number(h.change24hPct,1)}%`:'—',
        ]}))}
       />:<Empty body={isId?'Tidak ada saldo aktif yang dilaporkan.':'No active holdings reported.'}/>}
      </Tabs.Content>

      <Tabs.Content className="ws-tab-panel" value="pnl">
       {query.data.topPnlTokens.length?<DataTable
        caption={isId?'PnL token teratas':'Top token PnL'}
        headers={[isId?'Token':'Token',isId?'PnL terealisasi':'Realized PnL',isId?'Beli / Jual':'Buys / Sells',isId?'Volume beli':'Buy USD',isId?'Volume jual':'Sell USD']}
        rows={query.data.topPnlTokens.map(s=>({key:s.mint,cells:[
         isSolanaAddress(s.mint)?<Link key="t" href={`/app/tokens/${encodeURIComponent(s.mint)}`}><TokenIdentity symbol={s.symbol} name={s.name} imageUrl={s.imageUrl} compact/></Link>:<TokenIdentity symbol={s.symbol} name={s.name} imageUrl={s.imageUrl} compact/>,
         signedUsd(s.realizedPnlUsd,f.usd),
         `${s.totalBuys} / ${s.totalSells}`,
         f.usd(s.totalBuyUsd),
         f.usd(s.totalSellUsd),
        ]}))}
       />:<Empty body={isId?'Tidak ada riwayat PnL token yang signifikan.':'No notable token PnL reported.'}/>}
      </Tabs.Content>

      <Tabs.Content className="ws-tab-panel" value="trades">
       {query.data.recentTrades.length?<DataTable
        caption={isId?'Transaksi terbaru':'Recent trades'}
        headers={[isId?'Waktu':'Time',isId?'Arah':'Side','DEX',isId?'Volume (USD)':'Volume (USD)','Tx']}
        rows={query.data.recentTrades.map((tr,i)=>({key:tr.txHash||String(i),cells:[
         f.date(tr.at),
         <span key="k" className={`sm-chip ${tr.kind==='buy'?'sm-chip-pos':'sm-chip-neg'}`}>{tr.kind.toUpperCase()}</span>,
         tr.dexName,
         f.usd(tr.volumeUsd),
         tr.txHash?<a href={`https://solscan.io/tx/${encodeURIComponent(tr.txHash)}`} target="_blank" rel="noopener noreferrer">Solscan ↗</a>:'—',
        ]}))}
       />:<Empty body={isId?'Tidak ada transaksi terbaru.':'No recent trades reported.'}/>}
      </Tabs.Content>
     </Tabs.Root>

     <p className="research-note">{query.data.attribution} · {isId?'Snapshot on-demand (di-cache 60 detik).':'On-demand snapshot (cached 60s).'}</p>
    </div>
   )}
 </div>;
}
