import {describe,expect,it} from 'vitest';
import {HeliusSettingsInput,effectiveHeliusSettings,isSecretHeliusKey} from './helius-settings';

const primary='https://mainnet.helius-rpc.com/?api-key=primary-secret';
const fallback='https://mainnet.helius-rpc.com/?api-key=fallback-secret';
const env={HELIUS_RPC_URL:primary,HELIUS_RPC_FALLBACK_URL:fallback,HELIUS_API_KEY:'api-key-secret',HOLDER_RPC_URL:'https://holder.example/?api-key=holder-secret',HOLDER_RPC_FALLBACK_URL:'https://holder-fallback.example/?api-key=holder-fallback-secret',HELIUS_WEBHOOK_URL:'https://api.example.com/webhooks/helius',HELIUS_WEBHOOK_SECRET:'webhook-secret-value'};

describe('helius settings',()=>{
 it('turns environment endpoints into one-item pools',()=>{
  const settings=effectiveHeliusSettings([],env);
  expect(settings.rpcUrls).toEqual({value:[primary],source:'environment'});
  expect(settings.rpcFallbackUrls).toEqual({value:[fallback],source:'environment'});
  expect(settings.apiKey).toEqual({value:'api-key-secret',source:'environment'});
  expect(settings.holderRpcUrls).toEqual({value:['https://holder.example/?api-key=holder-secret'],source:'environment'});
  expect(settings.holderRpcFallbackUrls).toEqual({value:['https://holder-fallback.example/?api-key=holder-fallback-secret'],source:'environment'});
  expect(settings.webhookUrl).toEqual({value:'https://api.example.com/webhooks/helius',source:'environment'});
  expect(settings.webhookSecret).toEqual({value:'webhook-secret-value',source:'environment'});
  expect(settings.ready).toEqual({rpc:true,holder:true,webhook:true});
 });
 it('prefers saved pools, deduplicates them, and never repeats a URL in both tiers',()=>{
  const settings=effectiveHeliusSettings([
   {key:'integrations.helius.rpc_urls',value:[primary,'https://ready-2.example/?api-key=two',primary]},
   {key:'integrations.helius.rpc_fallback_urls',value:[fallback,primary]},
   {key:'integrations.helius.api_key',value:'ready-api-key'},
   {key:'integrations.helius.holder_rpc_urls',value:[]},
  ],env);
  expect(settings.rpcUrls).toEqual({value:[primary,'https://ready-2.example/?api-key=two'],source:'database'});
  expect(settings.rpcFallbackUrls).toEqual({value:[fallback],source:'database'});
  expect(settings.apiKey).toEqual({value:'ready-api-key',source:'database'});
  expect(settings.holderRpcUrls).toEqual({value:[],source:'database'});
  expect(settings.ready.rpc).toBe(true);
 });
 it('reads a legacy single endpoint when no pool has been saved',()=>{
  const settings=effectiveHeliusSettings([
   {key:'integrations.helius.rpc_url',value:'https://legacy.example/?api-key=old'},
   {key:'integrations.helius.rpc_fallback_url',value:''},
  ],env);
  expect(settings.rpcUrls).toEqual({value:['https://legacy.example/?api-key=old'],source:'database'});
  expect(settings.rpcFallbackUrls).toEqual({value:[],source:'database'});
 });
 it('ignores invalid stored values and reports them instead of applying them',()=>{
  const settings=effectiveHeliusSettings([
   {key:'integrations.helius.rpc_urls',value:['ftp://not-http']},
   {key:'integrations.helius.rpc_fallback_urls',value:'not an array'},
   {key:'integrations.helius.api_key',value:'has spaces'},
   {key:'integrations.helius.webhook_secret',value:'line\nbreak'},
  ],env);
  expect(settings.rpcUrls).toEqual({value:[primary],source:'environment'});
  expect(settings.rpcFallbackUrls).toEqual({value:[fallback],source:'environment'});
  expect(settings.apiKey).toEqual({value:'api-key-secret',source:'environment'});
  expect(settings.webhookSecret).toEqual({value:'webhook-secret-value',source:'environment'});
  expect(settings.invalid.sort()).toEqual([
   'integrations.helius.api_key',
   'integrations.helius.rpc_fallback_urls',
   'integrations.helius.rpc_urls',
   'integrations.helius.webhook_secret',
  ]);
 });
 it('reports webhook readiness only when the key, URL and secret are all present',()=>{
  expect(effectiveHeliusSettings([{key:'integrations.helius.api_key',value:''}],env).ready.webhook).toBe(false);
  expect(effectiveHeliusSettings([{key:'integrations.helius.webhook_url',value:''}],env).ready.webhook).toBe(false);
  expect(effectiveHeliusSettings([{key:'integrations.helius.webhook_secret',value:''}],env).ready.webhook).toBe(false);
 });
 it('accepts up to eight endpoints per tier and rejects unknown or malformed input',()=>{
  const eight=Array.from({length:8},(_,index)=>`https://rpc-${index}.example/?api-key=x`);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.rpc_urls':eight,'integrations.helius.api_key':'abcdef-123'}).success).toBe(true);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.rpc_urls':[...eight,'https://rpc-9.example/?api-key=x']}).success).toBe(false);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.rpc_fallback_urls':[]}).success).toBe(true);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.rpc_urls':['ftp://nope']}).success).toBe(false);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.rpc_urls':['https://space.example/a b']}).success).toBe(false);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.api_key':'key with spaces'}).success).toBe(false);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.webhook_secret':'a\nb'}).success).toBe(false);
  expect(HeliusSettingsInput.safeParse({'integrations.helius.unknown':'x'}).success).toBe(false);
 });
  it('marks every RPC endpoint and both credentials as write-only',()=>{
   for(const key of ['integrations.helius.rpc_urls','integrations.helius.rpc_fallback_urls','integrations.helius.rpc_url','integrations.helius.rpc_fallback_url','integrations.helius.api_keys','integrations.helius.api_key','integrations.helius.holder_rpc_urls','integrations.helius.holder_rpc_fallback_urls','integrations.helius.holder_rpc_url','integrations.helius.holder_rpc_fallback_url','integrations.helius.webhook_secret'])expect(isSecretHeliusKey(key)).toBe(true);
   expect(isSecretHeliusKey('integrations.helius.webhook_url')).toBe(false);
  });
  it('supports up to eight deduplicated Helius API keys from database or env and clears with an empty pool',()=>{
   const pool=effectiveHeliusSettings([{key:'integrations.helius.api_keys',value:['key-1','key-2','key-1']}],env);
   expect(pool.apiKeys).toEqual({value:['key-1','key-2'],source:'database'});
   expect(pool.apiKey).toEqual({value:'key-1',source:'database'});
   expect(pool.ready.webhook).toBe(true);
   const envPool=effectiveHeliusSettings([],{...env,HELIUS_API_KEYS:'env-1, env-2 env-1'});
   expect(envPool.apiKeys).toEqual({value:['env-1','env-2'],source:'environment'});
   expect(effectiveHeliusSettings([{key:'integrations.helius.api_keys',value:[]}],env).ready.webhook).toBe(false);
   const eightKeys=Array.from({length:8},(_,i)=>`key_${i}`);
   expect(HeliusSettingsInput.safeParse({'integrations.helius.api_keys':eightKeys}).success).toBe(true);
   expect(HeliusSettingsInput.safeParse({'integrations.helius.api_keys':[...eightKeys,'key_9']}).success).toBe(false);
   expect(HeliusSettingsInput.safeParse({'integrations.helius.api_keys':['bad key']}).success).toBe(false);
  });
  it('resolves Helius plan tier from database over environment with free as default',()=>{
   expect(effectiveHeliusSettings([],{}).plan).toEqual({value:'free',source:'default'});
   expect(effectiveHeliusSettings([],{HELIUS_PLAN:'developer'}).plan).toEqual({value:'developer',source:'environment'});
   expect(effectiveHeliusSettings([{key:'integrations.helius.plan',value:'developer'}],{HELIUS_PLAN:'free'}).plan).toEqual({value:'developer',source:'database'});
   expect(HeliusSettingsInput.safeParse({'integrations.helius.plan':'developer'}).success).toBe(true);
   expect(HeliusSettingsInput.safeParse({'integrations.helius.plan':'enterprise'}).success).toBe(false);
  });
 });
