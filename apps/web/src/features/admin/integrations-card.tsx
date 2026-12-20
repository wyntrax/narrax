'use client';
import {useState} from 'react';
import {useMutation,useQuery} from '@tanstack/react-query';
import {useTranslations} from 'next-intl';
import {IntegrationSettingsInput,TelegramChatId} from '@narra/shared';
import {ApiError} from '@/lib/api';
import {Loading,ResourceError} from '@/features/research/ui';
import type {AdminApi} from './api';
import type {Integrations} from './contracts';
import './integrations-card.css';

type Form={telegramEnabled:boolean;chatId:string;healthChatId:string;botToken:string;maxAgeMin:string;maxPerRun:string;sendDelayMs:string;allowUnknownSafety:boolean;tregEnabled:boolean;tregToken:string;tregOrg:string;wyntraxEnabled:boolean;wyntraxApiUrl:string;wyntraxApiKey:string;wyntraxCreatorId:string;coingeckoEnabled:boolean;coingeckoApiKey:string;coingeckoBaseUrl:string;coingeckoMinIntervalMs:string;coingeckoMaxInfoCalls:string;aiApiKey:string;aiBaseUrl:string;aiRequestStyle:'standard'|'bare'|'full'};

const DEFAULT_WYNTRAX={enabled:{value:false,source:'default' as const},apiUrl:{value:'https://wyntrax.xyz',source:'default' as const},apiKey:{configured:false,source:'default' as const},creatorId:{value:null,source:'default' as const}};
const DEFAULT_COINGECKO={enabled:{value:false,source:'default' as const},apiKey:{configured:false,source:'default' as const},baseUrl:{value:'https://pro-api.coingecko.com/api/v3/onchain',source:'default' as const},minIntervalMs:{value:1200,source:'default' as const},maxInfoCallsPerRun:{value:40,source:'default' as const}};
const DEFAULT_AI={apiKey:{configured:false,source:'default' as const},baseUrl:{value:'https://api.vikey.ai/v1',source:'default' as const},requestStyle:{value:'standard' as const,source:'default' as const}};
const text=(value:string|null)=>value??'';
const number=(value:number)=>String(value);
const fromView=(view:Integrations):Form=>{
  const wx=view.wyntrax??DEFAULT_WYNTRAX;
  const cg=view.coingecko??DEFAULT_COINGECKO;
  const ai=view.ai??DEFAULT_AI;
  return {
    telegramEnabled:view.telegram.enabled.value,
    chatId:text(view.telegram.chatId.value),
    healthChatId:text(view.telegram.healthChatId?.value??null),
    botToken:'',
    maxAgeMin:number(view.telegram.maxAgeMin.value),
    maxPerRun:number(view.telegram.maxPerRun.value),
    sendDelayMs:number(view.telegram.sendDelayMs.value),
    allowUnknownSafety:view.telegram.allowUnknownSafety?.value??true,
    tregEnabled:view.treg.enabled.value,
    tregToken:'',
    tregOrg:text(view.treg.org.value),
    wyntraxEnabled:wx.enabled.value,
    wyntraxApiUrl:text(wx.apiUrl.value),
    wyntraxApiKey:'',
    wyntraxCreatorId:text(wx.creatorId.value),
    coingeckoEnabled:cg.enabled.value,
    coingeckoApiKey:'',
    coingeckoBaseUrl:text(cg.baseUrl.value),
    coingeckoMinIntervalMs:number(cg.minIntervalMs.value),
    coingeckoMaxInfoCalls:number(cg.maxInfoCallsPerRun.value),
    aiApiKey:'',
    aiBaseUrl:text(ai.baseUrl.value),
    aiRequestStyle:ai.requestStyle.value,
  };
};
const digits=(value:string)=>value.trim()&&/^\d+$/.test(value.trim())?Number(value.trim()):NaN;

export function IntegrationsCard({api,queryKey}:{api:AdminApi;queryKey:readonly unknown[]}) {
  const t=useTranslations('workspace.integrations');
  const query=useQuery({queryKey,queryFn:()=>api.integrations(),retry:false,gcTime:0});
  return <section className="admin-card admin-wide" aria-labelledby="integrations-title">
    <h2 id="integrations-title">{t('title')}</h2><p>{t('help')}</p>
    {query.isPending?<Loading/>:query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:<IntegrationsForm api={api} initial={query.data}/>}
  </section>;
}

export function IntegrationsForm({api,initial}:{api:AdminApi;initial:Integrations}) {
  const t=useTranslations('workspace.integrations');
  const [baseline,setBaseline]=useState(initial),[form,setForm]=useState(()=>fromView(initial)),[reason,setReason]=useState('');
  const set=<K extends keyof Form>(key:K,value:Form[K])=>{save.reset();test.reset();cgTest.reset();setForm(current=>({...current,[key]:value}));};
  const changedPayload=()=>{
    const payload:Record<string,unknown>={};
    if(form.telegramEnabled!==baseline.telegram.enabled.value)payload['integrations.telegram.enabled']=form.telegramEnabled;
    if(form.chatId.trim()!==text(baseline.telegram.chatId.value))payload['integrations.telegram.chat_id']=form.chatId.trim();
    if(form.healthChatId.trim()!==text(baseline.telegram.healthChatId?.value??null))payload['integrations.telegram.health_chat_id']=form.healthChatId.trim();
    if(form.botToken.trim())payload['integrations.telegram.bot_token']=form.botToken.trim();
    if(form.maxAgeMin!==number(baseline.telegram.maxAgeMin.value))payload['integrations.telegram.max_age_min']=digits(form.maxAgeMin);
    if(form.maxPerRun!==number(baseline.telegram.maxPerRun.value))payload['integrations.telegram.max_per_run']=digits(form.maxPerRun);
    if(form.sendDelayMs!==number(baseline.telegram.sendDelayMs.value))payload['integrations.telegram.send_delay_ms']=digits(form.sendDelayMs);
    if(form.allowUnknownSafety!==(baseline.telegram.allowUnknownSafety?.value??true))payload['integrations.telegram.allow_unknown_safety']=form.allowUnknownSafety;
    if(form.tregEnabled!==baseline.treg.enabled.value)payload['integrations.treg.enabled']=form.tregEnabled;
    if(form.tregToken.trim())payload['integrations.treg.token']=form.tregToken.trim();
    if(form.tregOrg.trim()!==text(baseline.treg.org.value))payload['integrations.treg.org']=form.tregOrg.trim();
    const wx=baseline.wyntrax??DEFAULT_WYNTRAX;
    if(form.wyntraxEnabled!==wx.enabled.value)payload['integrations.wyntrax.enabled']=form.wyntraxEnabled;
    if(form.wyntraxApiUrl.trim()!==text(wx.apiUrl.value))payload['integrations.wyntrax.api_url']=form.wyntraxApiUrl.trim();
    if(form.wyntraxApiKey.trim())payload['integrations.wyntrax.api_key']=form.wyntraxApiKey.trim();
    if(form.wyntraxCreatorId.trim()!==text(wx.creatorId.value))payload['integrations.wyntrax.creator_id']=form.wyntraxCreatorId.trim();
    const cg=baseline.coingecko??DEFAULT_COINGECKO;
    if(form.coingeckoEnabled!==cg.enabled.value)payload['integrations.coingecko.enabled']=form.coingeckoEnabled;
    if(form.coingeckoApiKey.trim())payload['integrations.coingecko.api_key']=form.coingeckoApiKey.trim();
    if(form.coingeckoBaseUrl.trim()!==text(cg.baseUrl.value))payload['integrations.coingecko.base_url']=form.coingeckoBaseUrl.trim();
    if(form.coingeckoMinIntervalMs!==number(cg.minIntervalMs.value))payload['integrations.coingecko.min_interval_ms']=digits(form.coingeckoMinIntervalMs);
    if(form.coingeckoMaxInfoCalls!==number(cg.maxInfoCallsPerRun.value))payload['integrations.coingecko.max_info_calls_per_run']=digits(form.coingeckoMaxInfoCalls);
    const ai=baseline.ai??DEFAULT_AI;
    if(form.aiApiKey.trim())payload['integrations.ai.api_key']=form.aiApiKey.trim();
    if(form.aiBaseUrl.trim()!==text(ai.baseUrl.value))payload['integrations.ai.base_url']=form.aiBaseUrl.trim();
    if(form.aiRequestStyle!==ai.requestStyle.value)payload['integrations.ai.request_style']=form.aiRequestStyle;
    return payload;
  };
  const payload=changedPayload();
  const parsed=IntegrationSettingsInput.safeParse(payload);
  const changed=Object.keys(payload).length>0;
  const valid=parsed.success&&changed&&!!reason.trim();
  const save=useMutation({mutationFn:()=>api.saveIntegrations(parsed.success?payload:{},reason.trim()),onSuccess:next=>{setBaseline(next);setForm(fromView(next));setReason('');}});
  const chatValid=TelegramChatId.safeParse(form.chatId.trim()).success;
  const healthChatValid=!form.healthChatId.trim()||TelegramChatId.safeParse(form.healthChatId.trim()).success;
  const tokenAvailable=!!form.botToken.trim()||baseline.telegram.botToken.configured;
  const test=useMutation({mutationFn:()=>api.testTelegram(form.chatId.trim()||undefined,form.botToken.trim()||undefined)});
  const cgState=baseline.coingecko??DEFAULT_COINGECKO;
  const aiState=baseline.ai??DEFAULT_AI;
  const cgKeyAvailable=!!form.coingeckoApiKey.trim()||cgState.apiKey.configured;
  const cgTest=useMutation({mutationFn:()=>api.testCoinGecko(form.coingeckoApiKey.trim()||undefined,form.coingeckoBaseUrl.trim()||undefined)});
  const aiKeyAvailable=!!form.aiApiKey.trim()||aiState.apiKey.configured;
  const aiTest=useMutation({mutationFn:()=>api.testAi({
    ...(form.aiApiKey.trim()?{apiKey:form.aiApiKey.trim()}:{}),
    ...(form.aiBaseUrl.trim()?{baseUrl:form.aiBaseUrl.trim()}:{}),
    requestStyle:form.aiRequestStyle,
  })});
  const error=(e:unknown)=>{
    const code=e instanceof ApiError?e.code:'';
    if(code==='TELEGRAM_NOT_CONFIGURED')return t('notConfiguredError');
    if(code==='TELEGRAM_TEST_FAILED')return t('testFailed');
    if(code==='TREG_TOKEN_REQUIRED')return t('tregTokenRequired');
    if(code==='WYNTRAX_KEY_REQUIRED')return t('wyntraxKeyRequired');
    if(code==='COINGECKO_KEY_REQUIRED')return t('coingeckoKeyRequired');
    if(code==='COINGECKO_UNAUTHORIZED')return t('coingeckoUnauthorized');
    if(code==='COINGECKO_RATE_LIMITED')return t('rateLimited');
    if(code==='COINGECKO_TEST_FAILED')return t('coingeckoTestFailed');
    if(code==='AI_KEY_REQUIRED')return t('aiKeyRequired');
    if(code==='AI_TEST_FAILED')return t('aiTestFailed');
    if(code==='INVALID_INPUT')return t('invalid');
    if(code==='UNAUTHORIZED'||code==='FORBIDDEN')return t('unauthorized');
    if(code==='RATE_LIMITED')return t('rateLimited');
    return t('error');
  };
  const source=(value:'database'|'environment'|'default')=>t(value);
  return <form className="admin-form" onSubmit={event=>{event.preventDefault();if(valid)save.mutate();}}>
    <fieldset className="integrations-group"><legend><b>{t('telegram')}</b></legend><small>{t('telegramHelp')}</small>
      <label className="admin-check"><input type="checkbox" checked={form.telegramEnabled} onChange={event=>set('telegramEnabled',event.target.checked)}/><span><b>{t('enabled')}</b><small>{t('telegramEnabledHelp')}</small></span></label>
      <div className="admin-field"><label htmlFor="integration-chat">{t('chatId')}</label><input id="integration-chat" value={form.chatId} maxLength={100} placeholder="-1001234567890" onChange={event=>set('chatId',event.target.value.trim())} aria-invalid={!chatValid}/><small>{t('chatIdHelp')} · {t('source')}: {source(baseline.telegram.chatId.source)}</small></div>
      <div className="admin-field"><label htmlFor="integration-health-chat">{t('healthChatId')}</label><input id="integration-health-chat" value={form.healthChatId} maxLength={100} placeholder="-1001234567890" onChange={event=>set('healthChatId',event.target.value.trim())} aria-invalid={!healthChatValid}/><small>{t('healthChatIdHelp')} · {t('source')}: {source(baseline.telegram.healthChatId?.source??'default')}</small></div>
      <div className="admin-field"><label htmlFor="integration-bot-token">{t('botToken')}</label><input id="integration-bot-token" type="password" autoComplete="off" spellCheck={false} maxLength={300} value={form.botToken} placeholder={baseline.telegram.botToken.configured?t('tokenSaved'):t('tokenMissing')} onChange={event=>set('botToken',event.target.value)}/><small>{t('botTokenHelp')} · {t('current')}: {baseline.telegram.botToken.configured?t('configured'):t('notConfigured')} ({source(baseline.telegram.botToken.source)})</small></div>
      <div className="admin-field"><label htmlFor="integration-max-age">{t('maxAge')}</label><input id="integration-max-age" inputMode="numeric" value={form.maxAgeMin} onChange={event=>set('maxAgeMin',event.target.value.trim())}/></div>
      <div className="admin-field"><label htmlFor="integration-max-run">{t('maxPerRun')}</label><input id="integration-max-run" inputMode="numeric" value={form.maxPerRun} onChange={event=>set('maxPerRun',event.target.value.trim())}/></div>
      <div className="admin-field"><label htmlFor="integration-delay">{t('sendDelay')}</label><input id="integration-delay" inputMode="numeric" value={form.sendDelayMs} onChange={event=>set('sendDelayMs',event.target.value.trim())}/></div>
      <label className="admin-check"><input type="checkbox" checked={form.allowUnknownSafety} onChange={event=>set('allowUnknownSafety',event.target.checked)}/><span><b>{t('allowUnknownSafety')}</b><small>{t('allowUnknownSafetyHelp')}</small></span></label>
      <div className="admin-actions"><button type="button" className="research-control" disabled={!chatValid||!tokenAvailable||test.isPending||save.isPending} onClick={()=>test.mutate()}>{t('test')}</button></div>
      {test.isSuccess&&<p role="status" className="admin-ok">{t('tested')}</p>}{test.isError&&<p role="alert" className="admin-bad">{error(test.error)}</p>}
    </fieldset>
    <fieldset className="integrations-group"><legend><b>{t('treg')}</b></legend><small>{t('tregHelp')}</small>
      <label className="admin-check"><input type="checkbox" checked={form.tregEnabled} onChange={event=>set('tregEnabled',event.target.checked)}/><span><b>{t('enabled')}</b><small>{t('tregEnabledHelp')}</small></span></label>
      <div className="admin-field"><label htmlFor="integration-treg-token">{t('tregToken')}</label><input id="integration-treg-token" type="password" autoComplete="off" spellCheck={false} maxLength={500} value={form.tregToken} placeholder={baseline.treg.token.configured?t('tokenSaved'):t('tokenMissing')} onChange={event=>set('tregToken',event.target.value)}/><small>{t('tregTokenHelp')} · {t('current')}: {baseline.treg.token.configured?t('configured'):t('notConfigured')} ({source(baseline.treg.token.source)})</small></div>
      <div className="admin-field"><label htmlFor="integration-treg-org">{t('tregOrg')}</label><input id="integration-treg-org" maxLength={200} value={form.tregOrg} onChange={event=>set('tregOrg',event.target.value.trim())}/><small>{t('tregOrgHelp')} · {t('source')}: {source(baseline.treg.org.source)}</small></div>
    </fieldset>
    <fieldset className="integrations-group"><legend><b>{t('wyntrax')}</b></legend><small>{t('wyntraxHelp')}</small>
      <label className="admin-check"><input type="checkbox" checked={form.wyntraxEnabled} onChange={event=>set('wyntraxEnabled',event.target.checked)}/><span><b>{t('enabled')}</b><small>{t('wyntraxEnabledHelp')}</small></span></label>
      <div className="admin-field"><label htmlFor="integration-wyntrax-url">{t('wyntraxApiUrl')}</label><input id="integration-wyntrax-url" maxLength={500} placeholder="https://wyntrax.xyz" value={form.wyntraxApiUrl} onChange={event=>set('wyntraxApiUrl',event.target.value.trim())}/><small>{t('wyntraxApiUrlHelp')} · {t('source')}: {source((baseline.wyntrax??DEFAULT_WYNTRAX).apiUrl.source)}</small></div>
      <div className="admin-field"><label htmlFor="integration-wyntrax-key">{t('wyntraxApiKey')}</label><input id="integration-wyntrax-key" type="password" autoComplete="off" spellCheck={false} maxLength={300} value={form.wyntraxApiKey} placeholder={(baseline.wyntrax??DEFAULT_WYNTRAX).apiKey.configured?t('wyntraxKeySaved'):t('wyntraxKeyMissing')} onChange={event=>set('wyntraxApiKey',event.target.value)}/><small>{t('wyntraxApiKeyHelp')} · {t('current')}: {(baseline.wyntrax??DEFAULT_WYNTRAX).apiKey.configured?t('configured'):t('notConfigured')} ({source((baseline.wyntrax??DEFAULT_WYNTRAX).apiKey.source)})</small></div>
      <div className="admin-field"><label htmlFor="integration-wyntrax-creator">{t('wyntraxCreatorId')}</label><input id="integration-wyntrax-creator" maxLength={128} placeholder="ck..." value={form.wyntraxCreatorId} onChange={event=>set('wyntraxCreatorId',event.target.value.trim())}/><small>{t('wyntraxCreatorIdHelp')} · {t('source')}: {source((baseline.wyntrax??DEFAULT_WYNTRAX).creatorId.source)}</small></div>
    </fieldset>
    <fieldset className="integrations-group"><legend><b>{t('coingecko')}</b></legend><small>{t('coingeckoHelp')}</small>
      <label className="admin-check"><input type="checkbox" checked={form.coingeckoEnabled} onChange={event=>set('coingeckoEnabled',event.target.checked)}/><span><b>{t('enabled')}</b><small>{t('coingeckoEnabledHelp')}</small></span></label>
      <div className="admin-field"><label htmlFor="integration-cg-key">{t('coingeckoApiKey')}</label><input id="integration-cg-key" type="password" autoComplete="off" spellCheck={false} maxLength={300} value={form.coingeckoApiKey} placeholder={cgState.apiKey.configured?t('coingeckoKeySaved'):t('coingeckoKeyMissing')} onChange={event=>set('coingeckoApiKey',event.target.value)}/><small>{t('coingeckoApiKeyHelp')} · {t('current')}: {cgState.apiKey.configured?t('configured'):t('notConfigured')} ({source(cgState.apiKey.source)})</small></div>
      <div className="admin-field"><label htmlFor="integration-cg-url">{t('coingeckoBaseUrl')}</label><input id="integration-cg-url" maxLength={500} placeholder="https://pro-api.coingecko.com/api/v3/onchain" value={form.coingeckoBaseUrl} onChange={event=>set('coingeckoBaseUrl',event.target.value.trim())}/><small>{t('coingeckoBaseUrlHelp')} · {t('source')}: {source(cgState.baseUrl.source)}</small></div>
      <div className="admin-field"><label htmlFor="integration-cg-interval">{t('coingeckoMinInterval')}</label><input id="integration-cg-interval" inputMode="numeric" value={form.coingeckoMinIntervalMs} onChange={event=>set('coingeckoMinIntervalMs',event.target.value.trim())}/><small>{t('coingeckoMinIntervalHelp')}</small></div>
      <div className="admin-field"><label htmlFor="integration-cg-max-calls">{t('coingeckoMaxInfoCalls')}</label><input id="integration-cg-max-calls" inputMode="numeric" value={form.coingeckoMaxInfoCalls} onChange={event=>set('coingeckoMaxInfoCalls',event.target.value.trim())}/><small>{t('coingeckoMaxInfoCallsHelp')}</small></div>
      <div className="admin-actions"><button type="button" className="research-control" disabled={!cgKeyAvailable||cgTest.isPending||save.isPending} onClick={()=>cgTest.mutate()}>{t('coingeckoTest')}</button></div>
      {cgTest.isSuccess&&<p role="status" className="admin-ok">{t('coingeckoTested',{latencyMs:cgTest.data.latencyMs,pools:cgTest.data.pools})}</p>}{cgTest.isError&&<p role="alert" className="admin-bad">{error(cgTest.error)}</p>}
    </fieldset>
    <fieldset className="integrations-group"><legend><b>{t('ai')}</b></legend><small>{t('aiHelp')}</small>
      <div className="admin-field"><label htmlFor="integration-ai-key">{t('aiApiKey')}</label><input id="integration-ai-key" type="password" autoComplete="off" spellCheck={false} maxLength={300} value={form.aiApiKey} placeholder={aiState.apiKey.configured?t('aiKeySaved'):t('aiKeyMissing')} onChange={event=>set('aiApiKey',event.target.value)}/><small>{t('aiApiKeyHelp')} · {t('current')}: {aiState.apiKey.configured?t('configured'):t('notConfigured')} ({source(aiState.apiKey.source)})</small></div>
      <div className="admin-field"><label htmlFor="integration-ai-url">{t('aiBaseUrl')}</label><input id="integration-ai-url" maxLength={500} placeholder="https://api.vikey.ai/v1" value={form.aiBaseUrl} onChange={event=>set('aiBaseUrl',event.target.value.trim())}/><small>{t('aiBaseUrlHelp')} · {t('source')}: {source(aiState.baseUrl.source)}</small></div>
      <div className="admin-field"><label htmlFor="integration-ai-style">{t('aiRequestStyle')}</label><select id="integration-ai-style" value={form.aiRequestStyle} onChange={event=>set('aiRequestStyle',event.target.value as 'standard'|'bare'|'full')}><option value="standard">{t('aiStyleStandard')}</option><option value="bare">{t('aiStyleBare')}</option><option value="full">{t('aiStyleFull')}</option></select><small>{t('aiRequestStyleHelp')} · {t('source')}: {source(aiState.requestStyle.source)}</small></div>
      <div className="admin-actions"><button type="button" className="research-control" disabled={!aiKeyAvailable||aiTest.isPending||save.isPending} onClick={()=>aiTest.mutate()}>{t('aiTest')}</button></div>
      {aiTest.isSuccess&&<p role="status" className="admin-ok">{t('aiTested',{latencyMs:aiTest.data.latencyMs,model:aiTest.data.model})}</p>}{aiTest.isError&&<p role="alert" className="admin-bad">{error(aiTest.error)}</p>}
    </fieldset>
    <div className="admin-field"><label htmlFor="integration-reason">{t('reason')}</label><input id="integration-reason" maxLength={300} required value={reason} onChange={event=>{save.reset();setReason(event.target.value);}}/></div>
    <div className="admin-actions"><button type="submit" className="research-control admin-primary" disabled={!valid||save.isPending}>{t('save')}</button></div>
    {!parsed.success&&changed&&<p role="alert" className="admin-bad">{t('invalid')}</p>}
    {baseline.invalid.length>0&&<p role="alert" className="admin-bad">{t('invalidStored',{keys:baseline.invalid.join(', ')})}</p>}
    {save.isSuccess&&<p role="status" className="admin-ok">{t('saved')}</p>}{save.isError&&<p role="alert" className="admin-bad">{error(save.error)}</p>}
  </form>;
}
