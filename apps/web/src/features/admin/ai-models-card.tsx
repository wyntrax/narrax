'use client';
import {useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {useLocale,useTranslations} from 'next-intl';
import {Cpu} from 'lucide-react';
import {ApiError} from '@/lib/api';
import {Loading,ResourceError} from '@/features/research/ui';
import type {AdminApi} from './api';
import {AiModelsConfigSchema,type AiModelsConfig,type AiModelsResponse} from './contracts';

const PLACEHOLDER_MODELS = new Set(['gpt-6-luna', 'gpt-6-sol']);

type Form = {
  fastModel: string;
  reasoningModel: string;
  judgeModel: string;
  reasoningLevel: 'low' | 'medium' | 'high';
  temperature: string;
  maxTokensPerCall: string;
  tokenBudget: string;
  chatTokenBudget: string;
  chatTokensPerUserPerDay: string;
};

const toForm = (cfg: AiModelsConfig): Form => ({
  fastModel: cfg.fastModel,
  reasoningModel: cfg.reasoningModel,
  judgeModel: cfg.judgeModel ?? '',
  reasoningLevel: cfg.reasoningLevel,
  temperature: String(cfg.temperature),
  maxTokensPerCall: String(cfg.maxTokensPerCall),
  tokenBudget: String(cfg.tokenBudget),
  chatTokenBudget: String(cfg.chatTokenBudget),
  chatTokensPerUserPerDay: String(cfg.chatTokensPerUserPerDay),
});

const parseIntField = (value: string) => value.trim() && /^\d+$/.test(value.trim()) ? Number(value.trim()) : NaN;
const parseFloatField = (value: string) => value.trim() && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : NaN;

/** Admin controls for AI model IDs, generation parameters, token budgets, and the global AI kill switch. */
export function AiModelsCard({api,queryKey}:{api:AdminApi;queryKey:readonly unknown[]}){
  const t=useTranslations('workspace.aiModels');
  const query=useQuery({queryKey,queryFn:()=>api.aiModels(),retry:false,gcTime:0});
  const queryClient=useQueryClient();
  return <section className="admin-card admin-wide" aria-labelledby="ai-models-title">
    <h2 id="ai-models-title"><Cpu size={20} aria-hidden="true"/> {t('title')}</h2>
    <p>{t('help')}</p>
    {query.isPending?<Loading/>:query.isError?<ResourceError error={query.error} retry={()=>void query.refetch()}/>:<AiModelsForm api={api} initial={query.data} onChanged={()=>void queryClient.invalidateQueries({queryKey})}/>}
  </section>;
}

export function AiModelsForm({api,initial,onChanged}:{api:AdminApi;initial:AiModelsResponse;onChanged?:()=>void}){
  const t=useTranslations('workspace.aiModels');
  const locale=useLocale();
  const [baseline,setBaseline]=useState(initial.config);
  const [form,setForm]=useState<Form>(()=>toForm(initial.config));
  const [enabled,setEnabled]=useState(initial.enabled);

  const toggle=useMutation({
    mutationFn:(next:boolean)=>api.setAiEnabled(next),
    onSuccess:data=>{setEnabled(data.enabled);onChanged?.();},
  });

  const candidate:AiModelsConfig={
    ...baseline,
    fastModel:form.fastModel.trim(),
    reasoningModel:form.reasoningModel.trim(),
    judgeModel:form.judgeModel.trim()||null,
    reasoningLevel:form.reasoningLevel,
    temperature:parseFloatField(form.temperature),
    maxTokensPerCall:parseIntField(form.maxTokensPerCall),
    tokenBudget:parseIntField(form.tokenBudget),
    chatTokenBudget:parseIntField(form.chatTokenBudget),
    chatTokensPerUserPerDay:parseIntField(form.chatTokensPerUserPerDay),
  };

  const parsed=AiModelsConfigSchema.safeParse(candidate);
  const changed=
    candidate.fastModel!==baseline.fastModel||
    candidate.reasoningModel!==baseline.reasoningModel||
    candidate.judgeModel!==baseline.judgeModel||
    candidate.reasoningLevel!==baseline.reasoningLevel||
    candidate.temperature!==baseline.temperature||
    candidate.maxTokensPerCall!==baseline.maxTokensPerCall||
    candidate.tokenBudget!==baseline.tokenBudget||
    candidate.chatTokenBudget!==baseline.chatTokenBudget||
    candidate.chatTokensPerUserPerDay!==baseline.chatTokensPerUserPerDay;

  const save=useMutation({
    mutationFn:()=>api.saveAiModels(parsed.success?parsed.data:candidate),
    onSuccess:data=>{
      setBaseline(data.config);
      setForm(toForm(data.config));
      onChanged?.();
    },
  });

  const set=<K extends keyof Form>(key:K,value:Form[K])=>{save.reset();setForm(prev=>({...prev,[key]:value}));};
  const hasPlaceholder=PLACEHOLDER_MODELS.has(baseline.fastModel.trim())||PLACEHOLDER_MODELS.has(baseline.reasoningModel.trim());
  const errorText=(e:unknown)=>{
    const code=e instanceof ApiError?e.code:'';
    if(code==='INVALID_INPUT')return t('invalid');
    if(code==='UNAUTHORIZED'||code==='FORBIDDEN')return t('unauthorized');
    if(code==='RATE_LIMITED')return t('rateLimited');
    return t('error');
  };

  return <form className="admin-form" onSubmit={event=>{event.preventDefault();if(changed&&parsed.success)save.mutate();}}>
    <div className="integrations-group">
      <label className="admin-check">
        <input type="checkbox" checked={enabled} disabled={toggle.isPending} onChange={event=>toggle.mutate(event.target.checked)}/>
        <span><b>{t('enabled')}</b><small>{t('enabledHelp')}</small></span>
      </label>
      <small>{t('usageToday',{used:initial.tokensUsedToday.toLocaleString(locale),budget:baseline.tokenBudget.toLocaleString(locale)})}</small>
      {hasPlaceholder&&<p role="alert" className="admin-bad">{t('placeholderWarning')}</p>}
      {toggle.isSuccess&&<p role="status" className="admin-ok">{t(enabled?'enabledOn':'enabledOff')}</p>}
      {toggle.isError&&<p role="alert" className="admin-bad">{errorText(toggle.error)}</p>}
    </div>
    <fieldset className="integrations-group"><legend><b>{t('modelsGroup')}</b></legend><small>{t('modelsHelp')}</small>
      <div className="admin-field"><label htmlFor="ai-fast-model">{t('fastModel')}</label><input id="ai-fast-model" maxLength={80} required value={form.fastModel} onChange={event=>set('fastModel',event.target.value)}/><small>{t('fastModelHelp')}</small></div>
      <div className="admin-field"><label htmlFor="ai-reasoning-model">{t('reasoningModel')}</label><input id="ai-reasoning-model" maxLength={80} required value={form.reasoningModel} onChange={event=>set('reasoningModel',event.target.value)}/><small>{t('reasoningModelHelp')}</small></div>
      <div className="admin-field"><label htmlFor="ai-judge-model">{t('judgeModel')}</label><input id="ai-judge-model" maxLength={80} placeholder={t('judgePlaceholder')} value={form.judgeModel} onChange={event=>set('judgeModel',event.target.value)}/><small>{t('judgeModelHelp')}</small></div>
    </fieldset>
    <fieldset className="integrations-group"><legend><b>{t('limitsGroup')}</b></legend>
      <div className="admin-field"><label htmlFor="ai-reasoning-level">{t('reasoningLevel')}</label><select id="ai-reasoning-level" value={form.reasoningLevel} onChange={event=>set('reasoningLevel',event.target.value as 'low'|'medium'|'high')}><option value="low">{t('levelLow')}</option><option value="medium">{t('levelMedium')}</option><option value="high">{t('levelHigh')}</option></select></div>
      <div className="admin-field"><label htmlFor="ai-temperature">{t('temperature')}</label><input id="ai-temperature" inputMode="decimal" value={form.temperature} onChange={event=>set('temperature',event.target.value)}/><small>{t('temperatureHelp')}</small></div>
      <div className="admin-field"><label htmlFor="ai-max-tokens">{t('maxTokensPerCall')}</label><input id="ai-max-tokens" inputMode="numeric" value={form.maxTokensPerCall} onChange={event=>set('maxTokensPerCall',event.target.value)}/></div>
      <div className="admin-field"><label htmlFor="ai-token-budget">{t('tokenBudget')}</label><input id="ai-token-budget" inputMode="numeric" value={form.tokenBudget} onChange={event=>set('tokenBudget',event.target.value)}/></div>
      <div className="admin-field"><label htmlFor="ai-chat-budget">{t('chatTokenBudget')}</label><input id="ai-chat-budget" inputMode="numeric" value={form.chatTokenBudget} onChange={event=>set('chatTokenBudget',event.target.value)}/></div>
      <div className="admin-field"><label htmlFor="ai-chat-user-budget">{t('chatTokensPerUserPerDay')}</label><input id="ai-chat-user-budget" inputMode="numeric" value={form.chatTokensPerUserPerDay} onChange={event=>set('chatTokensPerUserPerDay',event.target.value)}/></div>
    </fieldset>
    <div className="admin-actions"><button type="submit" className="research-control admin-primary" disabled={!changed||!parsed.success||save.isPending}>{t('save')}</button></div>
    {!parsed.success&&changed&&<p role="alert" className="admin-bad">{t('invalid')}</p>}
    {save.isSuccess&&<p role="status" className="admin-ok">{t('saved')}</p>}
    {save.isError&&<p role="alert" className="admin-bad">{errorText(save.error)}</p>}
  </form>;
}
