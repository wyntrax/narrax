import {describe,expect,it,vi} from 'vitest';
import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {NextIntlClientProvider} from 'next-intl';
import {AiModelsForm} from './ai-models-card';
import type {AdminApi} from './api';
import type {AiModelsResponse} from './contracts';
import en from '../../../messages/research/en.json';
import id from '../../../messages/research/id.json';

const initial:AiModelsResponse={
  enabled:true,
  tokensUsedToday:4320,
  config:{
    fastModel:'gemini-3.5-flash-lite',
    reasoningModel:'gemini-3.5-flash-lite',
    judgeModel:null,
    temperature:0.2,
    reasoningLevel:'medium',
    confidenceThreshold:0.75,
    tokenBudget:2_000_000,
    maxTokensPerCall:1500,
    chatTokenBudget:500_000,
    chatTokensPerUserPerDay:50_000,
    minOpportunityScoreForBuy:60,
    maxSuggestedSizePct:5,
    maxSlippageBps:150,
    maxPriceImpactPct:2,
  },
};

function setup(){
  const api={
    saveAiModels:vi.fn<AdminApi['saveAiModels']>().mockImplementation(async config=>({config})),
    setAiEnabled:vi.fn<AdminApi['setAiEnabled']>().mockImplementation(async enabled=>({enabled})),
  } as unknown as AdminApi;
  render(
    <NextIntlClientProvider locale="en" messages={{workspace:en}}>
      <QueryClientProvider client={new QueryClient({defaultOptions:{mutations:{retry:false}}})}>
        <AiModelsForm api={api} initial={initial}/>
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
  return {api};
}

describe('AI models admin form',()=>{
  it('saves updated model IDs while preserving untouched config fields',async()=>{
    const {api}=setup();
    const save=screen.getByRole('button',{name:en.aiModels.save});
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText(en.aiModels.fastModel),{target:{value:'glm-4.7'}});
    fireEvent.change(screen.getByLabelText(en.aiModels.reasoningModel),{target:{value:'kimi-k2.5'}});
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(()=>expect(api.saveAiModels).toHaveBeenCalledWith({
      ...initial.config,
      fastModel:'glm-4.7',
      reasoningModel:'kimi-k2.5',
    }));
    await screen.findByText(en.aiModels.saved);
  });

  it('toggles the global AI switch immediately',async()=>{
    const {api}=setup();
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(()=>expect(api.setAiEnabled).toHaveBeenCalledWith(false));
    await screen.findByText(en.aiModels.enabledOff);
  });

  it('has matching EN and ID aiModels message keys',()=>{
    expect(Object.keys(en.aiModels).sort()).toEqual(Object.keys(id.aiModels).sort());
  });
});
