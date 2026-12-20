import {createTransport} from '@/lib/api';
import {z} from 'zod';
import {ResearchWalletsSchema,CandidatesSchema,ResearchHealthSchema} from '@/features/research/wallet-research-contracts';
import {GrantSchema, OkSchema} from '@/lib/schemas';
import {GrantListSchema, LookupSchema, SettingsSchema, StatsSchema, RuntimeSettingsSchema,DataHealthSchema,IntegrationsSchema,HeliusSchema,HeliusTestSchema,TelegramTestSchema,CoinGeckoTestSchema,AiTestSchema,AiModelsConfigSchema,AiModelsResponseSchema,type AiModelsConfig} from './contracts';

/** Data health runs several 2,000-token scans and can exceed the default 10s transport timeout. */
const ADMIN_DATA_HEALTH_TIMEOUT_MS = 25_000;

/** Admin calls. The API rejects anyone who is not an admin with 403, so nothing here is a security boundary. */
export function createAdminApi(getToken: () => Promise<string | null>, base = process.env.NEXT_PUBLIC_API_URL ?? '', fetcher: typeof fetch = fetch, getIdentityToken?: () => Promise<string | null>) {
  const request = createTransport(base, getToken, fetcher, getIdentityToken);
  const user = (id: string) => `/v1/admin/users/${encodeURIComponent(id)}/entitlements`;
  return {
    researchWallets:(cursor?:string,opts?:{sort?:'id'|'recommended';readyOnly?:boolean;flowOnly?:boolean;review?:'APPROVED'|'PROVISIONAL'|'REJECTED';q?:string})=>{
      const p=new URLSearchParams({limit:'25',sort:opts?.sort??'recommended'});
      if(cursor)p.set('cursor',cursor);
      if(opts?.readyOnly)p.set('readyOnly','true');
      if(opts?.flowOnly)p.set('flowOnly','true');
      if(opts?.review)p.set('review',opts.review);
      if(opts?.q)p.set('q',opts.q);
      return request(`/v1/admin/wallets?${p.toString()}`,ResearchWalletsSchema);
    },
    researchHealth:()=>request('/v1/admin/wallet-research/health',ResearchHealthSchema),
    walletCandidates:(cursor?:string)=>request(`/v1/admin/wallet-candidates?limit=25${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`,CandidatesSchema),
    reviewResearch:(address:string,status:'APPROVED'|'REJECTED'|'PROVISIONAL',reason:string)=>request(`/v1/admin/wallets/${encodeURIComponent(address)}/research-review`,OkSchema,'POST',{status,reason}),
    importWallets:(wallets:Array<{address:string;label?:string}>)=>request('/v1/admin/wallets/import',z.object({added:z.number(),reactivated:z.number(),alreadyTracked:z.number(),invalid:z.array(z.object({index:z.number(),reason:z.string()})),syncRequested:z.boolean()}),'POST',{wallets}),
    reviewCandidate:(address:string,action:'approve'|'reject',reason:string)=>request(`/v1/admin/wallet-candidates/${encodeURIComponent(address)}/${action}`,z.object({approved:z.string().optional(),rejected:z.string().optional()}),'POST',{reason}),
    settings: () => request('/v1/admin/entitlements/settings', SettingsSchema),
    stats: () => request('/v1/admin/early-access/stats', StatsSchema),
    grants: () => request('/v1/admin/early-access/grants', GrantListSchema),
    lookup: (q: string) => request(`/v1/admin/users/lookup?${new URLSearchParams({q})}`, LookupSchema),
    save: (settings: Record<string, unknown>, reason: string, overridePrivyCheck = false) => request('/v1/admin/entitlements/settings', OkSchema, 'PUT', {settings, reason, overridePrivyCheck}),
    runtime: () => request('/v1/admin/runtime-settings', RuntimeSettingsSchema),
    integrations: () => request('/v1/admin/integrations', IntegrationsSchema),
    saveIntegrations: (settings: Record<string, unknown>, reason: string) => request('/v1/admin/integrations', IntegrationsSchema, 'PUT', {settings, reason}),
    helius: () => request('/v1/admin/helius', HeliusSchema),
    saveHelius: (settings: Record<string, unknown>, reason: string) => request('/v1/admin/helius', HeliusSchema, 'PUT', {settings, reason}),
    testHelius: (values: {rpcUrls?:string[];rpcFallbackUrls?:string[];holderRpcUrls?:string[];holderRpcFallbackUrls?:string[]}) => request('/v1/admin/helius/test', HeliusTestSchema, 'POST', values),
    testTelegram: (chatId?: string, botToken?: string) => request('/v1/admin/integrations/telegram/test', TelegramTestSchema, 'POST', {
      ...(chatId ? {chatId} : {}), ...(botToken ? {botToken} : {}),
    }),
    testCoinGecko: (apiKey?: string, baseUrl?: string) => request('/v1/admin/integrations/coingecko/test', CoinGeckoTestSchema, 'POST', {
      ...(apiKey ? {apiKey} : {}), ...(baseUrl ? {baseUrl} : {}),
    }),
    testAi: (input: {apiKey?: string; baseUrl?: string; requestStyle?: 'standard'|'bare'|'full'; model?: string}) => request('/v1/admin/integrations/ai/test', AiTestSchema, 'POST', input),
    aiModels: () => request('/v1/admin/ai-models', AiModelsResponseSchema),
    saveAiModels: (config: AiModelsConfig) => request('/v1/admin/ai-models', z.object({config: AiModelsConfigSchema}), 'PUT', config),
    setAiEnabled: (enabled: boolean) => request('/v1/admin/ai-enabled', z.object({enabled: z.boolean()}), 'PUT', {enabled}),
    dataHealth:()=>request('/v1/admin/data-health',DataHealthSchema,'GET',undefined,true,undefined,ADMIN_DATA_HEALTH_TIMEOUT_MS),
    checkPrivy: (appId: string, verificationKey: string) => request('/v1/admin/runtime-settings/check-privy', OkSchema, 'POST', {appId, verificationKey}),
    grant: (userId: string, validUntil: string, reason: string) => request(`${user(userId)}/grants`, GrantSchema, 'POST', {tier: 'EARLY_ACCESS', validUntil, reason}),
    revoke: (userId: string, grantId: string, reason: string) => request(`${user(userId)}/grants/${encodeURIComponent(grantId)}/revoke`, OkSchema, 'POST', {reason}),
  };
}
export type AdminApi = ReturnType<typeof createAdminApi>;
