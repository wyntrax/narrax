import {z} from 'zod';
import {InvestigationDiscovery} from '@narra/shared';
const date=z.string().datetime({offset:true}),n=z.number().finite(),text=z.string();
export const QualificationSchema=z.object({status:z.enum(['PROVISIONAL','QUALIFIED','REJECTED']),eligible:z.boolean(),reasons:z.array(text),rulesVersion:n,sample:z.object({closedTrades:n,closedTokens:n,observedDays:n,pnlSol:n.nullable(),medianRoi:n.nullable(),lastTradeAt:date.nullable(),checkedAt:date}).nullable().optional()});
export type Qualification=z.infer<typeof QualificationSchema>;
export const FlowPageSchema=z.object({asOf:date,filteredCount:n.int().nonnegative().nullish(),nextCursor:text.nullable(),walletMeta:z.record(z.object({label:text.nullable(),score:n.nullable(),style:text.nullable()})).optional(),trackRecord:z.array(z.object({horizonHours:n,total:n,measured:n,unknown:n,pending:n,hitRate:n.nullable(),medianReturnPct:n.nullable()})).optional(),items:z.array(z.object({id:text,side:z.enum(['BUY','SELL']),createdAt:date,stale:z.boolean(),walletCount:n,independentEntities:n,netFlowSol:n,entryPriceUsd:n,entryAt:date,entryTop10Pct:n.nullish(),currentLiquidityUsd:text.nullish(),currentMarketAt:date.nullish(),token:z.object({mint:text,symbol:text,name:text,imageUrl:text.nullish()}),evidence:z.object({trades:z.array(z.object({id:text,wallet:text,signature:text,side:text,amountSol:n,at:date}))}),measurements:z.array(z.object({horizonHours:n,status:z.enum(['PENDING','MEASURED','UNKNOWN']),dueAt:date,returnPct:n.nullable(),priceAt:date.nullable(),reason:text.nullable()}))}))});
export const TrendingWhalesSchema=z.object({checkedAt:date,stale:z.boolean(),items:z.array(z.object({address:text,poolSymbol:text,pairName:text,dexName:text,realizedPnlUsd:n,unrealizedPnlUsd:n,winRatePct:n.nullable(),totalTokens:n,lastTradeUsd:n}))});
export const EmergingSchema=z.object({snapshot:z.object({checkedAt:date,total:n,capped:z.boolean(),stale:z.boolean(),items:z.array(z.object({address:text,scannedTokens:n}))}).nullable(),trendingWhales:TrendingWhalesSchema.nullish()});
export const InstantWalletProfileSchema=z.object({
 address:text,
 smartScore:n,
 archetype:z.enum(['MEV_ARB_BOT','SMART_WHALE','ALPHA_TRADER','INSTITUTIONAL_VAULT','ACTIVE_DEX_TRADER','SOLANA_HOLDER','FRESH_WALLET']),
 totalValueUsd:n,
 totalHoldings:n,
 realizedPnlUsd:n,
 unrealizedPnlUsd:n,
 totalTokensTraded:n,
 winRatePct:n.nullable(),
 holdings:z.array(z.object({mint:text,symbol:text,name:text,tokenType:text,balance:n,priceUsd:n.nullable(),valueUsd:n,change24hPct:n.nullable(),liquidityUsd:n.nullable(),imageUrl:text.nullish()})),
 topPnlTokens:z.array(z.object({mint:text,symbol:text,name:text,realizedPnlUsd:n,unrealizedPnlUsd:n.nullable(),totalBuys:n,totalSells:n,totalBuyUsd:n.nullable(),totalSellUsd:n.nullable(),imageUrl:text.nullish()})),
 recentTrades:z.array(z.object({txHash:text,poolAddress:text.nullable(),dexName:text,kind:z.enum(['buy','sell']),fromTokenAddress:text,toTokenAddress:text,fromAmount:n,toAmount:n,volumeUsd:n.nullable(),at:date})),
 tracked:z.object({active:z.boolean(),label:text.nullable(),researchReview:text}).nullish(),
 cached:z.boolean().optional(),
 attribution:text,
 generatedAt:date,
});
export type InstantWalletProfile=z.infer<typeof InstantWalletProfileSchema>;
export const ResearchWalletsSchema=z.object({nextCursor:text.nullable(),items:z.array(z.object({address:text,label:text.nullable(),source:text,active:z.boolean(),score:n.nullable().optional(),style:text.nullable().optional(),leaderScore:n.nullable().optional(),automated:z.boolean().optional(),automationReasons:z.array(text).optional(),readyToApprove:z.boolean().optional(),flowSuitable:z.boolean().optional(),flowReasons:z.array(text).optional(),researchReview:text,researchReviewReason:text.nullable(),qualification:QualificationSchema}))});
export const CandidatesSchema=z.object({nextCursor:text.nullable().optional(),items:z.array(z.object({address:text,score:n,winnerTokens:n,status:text,createdAt:date,evidence:z.object({checkedAt:date.optional(),hitRate:n.optional(),avgRank:n.optional(),scannedTokens:n.optional(),winnerMints:z.array(text).optional()}).nullable()}))});
export const ResearchHealthSchema=z.object({checkedAt:date,enabled:z.boolean(),wallets:z.object({active:n,discovered:n,approved:n}).optional(),discovery:z.object({checkedAt:date,completeScans:n,noPrice:n,stalePrice:n,insufficientObservations:n,invalidPrice:n,tokensJudged:n,winners:n,candidates:n,emerging:n}).nullable(),flow:z.object({checkedAt:date,considered:n,created:n,withheld:n,capped:z.boolean(),withheldReasons:z.record(n).optional(),pending:n.optional(),pendingPublished:n.optional(),pendingExpired:n.optional(),pendingReasons:z.record(n).optional(),pendingExpiredReasons:z.record(n).optional()}).nullable(),tokenScans:z.array(InvestigationDiscovery.extend({tokenId:text,updatedAt:date})).optional()});
