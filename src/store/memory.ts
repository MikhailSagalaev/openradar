import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { recalculateVoteScoreAndStatus } from '../core/rules.ts';
import { matchesOccupationCodes } from '../core/isco.ts';
import { isRemoteLead, normalizeTechTokens, titleForLanguage } from '../core/text.ts';
import { contactKey, mergeContacts } from '../core/contacts.ts';
import type {
  ContactFlag,
  LeadDecision,
  LedgerEntry,
  ObservationRecord,
  ParticipantRecord,
  SignalRecord,
  StoredEvent,
  CreateSourceInput,
  FeedOptions,
  LeadDeliveryRecord,
  ListLeadsOptions,
  SitemapLeadRef,
  Store,
  UpdateSourceInput,
  UpsertGitHubUserInput,
  UserRecord,
  UserVoteResult,
  AdminStats,
  AdminUsersData,
  AgentUsageStats,
  ModelPayDay,
  ApiUsageDim,
  UserTelegramAccountInput,
  UserTelegramAccountRecord,
  UserSourceInput,
  UserSourceRecord,
} from '../core/store.ts';
import type { LeadReview, ReviewBucket } from '../core/reviews.ts';
import { disagreement, type LabelledDecision, type ModelDecision } from '../core/decisions.ts';
import type { EmployerRow, EmployerSummary, SourceQualityInput, LeadFactsFill, LeadMoney, LeadSighting, ResearchDailyRow, SourceActivity } from '../core/store.ts';
import type { PageFacts } from '../research/facts.ts';
import { COMPACT_DROP_METADATA_KEYS, lastDays, researchTextHead, SCORE_DECAY_PER_HOUR } from '../core/store.ts';
import { rawBodyLength } from '../core/indexable.ts';
import { archiveFileOf, archivedMonthWrittenAt, EXPORT_CLOCK_SLACK_MS, utcMonthEndsBy, utcMonthOf, writeJsonlGzAtomic } from './archive-file.ts';
import { computeSalaryMedians } from '../core/salary-sanity.ts';
import { normalizeSalary } from '../core/salary.ts';
import { MIN_CONFIDENCE, type ModelFacts } from '../research/model.ts';
import { countFailedInRow } from '../core/source-health.ts';
import { feedPriorityRank, feedRankScore } from '../core/feed-priority.ts';
import type { SourceFlowStats } from '../core/source-health.ts';
import type { SubscriptionRecord } from '../core/subscriptions.ts';
import type { VisaSponsorNote } from '../research/visa-sponsors.ts';
import type {
  Contact,
  Lead,
  LeadState,
  LeadStatus,
  LeadType,
  LeadVoteSignal,
  RunRecord,
  SourceHealth,
  SourceRecord,
  Stats,
} from '../core/types.ts';

export class MemoryStore implements Store {
  private sources = new Map<string, SourceRecord>();
  private leads = new Map<string, Lead>();
  private leadsByFingerprint = new Map<string, string>();
  private leadsByExternal = new Map<string, string>();
  private runs: RunRecord[] = [];
  private deliveries: Array<{ id: string; leadId: string; sink: string; status: string; error?: string; createdAt: string }> = [];
  private leadDeliveries = new Map<string, LeadDeliveryRecord>();
  private users = new Map<number, UserRecord>();
  private usersByGithubId = new Map<number, number>();
  private nextUserId = 1;
  private userVotes = new Map<string, LeadVoteSignal>();
  private sessions = new Map<string, { id: string; expiresAt: string; userId?: number }>();

  async init(): Promise<void> {}

  async listSources(): Promise<SourceRecord[]> {
    return Array.from(this.sources.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getSource(id: string): Promise<SourceRecord | null> {
    return this.sources.get(id) ?? null;
  }

  async createSource(input: CreateSourceInput): Promise<SourceRecord> {
    const now = new Date().toISOString();
    const id = input.id?.trim() || `${input.kind}_${randomUUID().slice(0, 8)}`;
    const record: SourceRecord = {
      id,
      kind: input.kind,
      title: input.title.trim(),
      enabled: input.enabled ?? true,
      config: input.config ?? {},
      createdAt: now,
      updatedAt: now,
    };
    this.sources.set(id, record);
    return record;
  }

  async updateSource(id: string, patch: UpdateSourceInput): Promise<SourceRecord | null> {
    const current = this.sources.get(id);
    if (!current) return null;
    // What the Postgres store does: the patch merges into the stored config, and a key named
    // with undefined is removed, not kept as undefined.
    const config = patch.config
      ? (Object.fromEntries(Object.entries({ ...current.config, ...patch.config }).filter(([, value]) => value !== undefined)) as Record<string, unknown>)
      : current.config;
    const updated: SourceRecord = {
      ...current,
      title: patch.title?.trim() || current.title,
      enabled: patch.enabled ?? current.enabled,
      config,
      updatedAt: new Date().toISOString(),
    };
    this.sources.set(id, updated);
    return updated;
  }

  async deleteSource(id: string): Promise<boolean> {
    return this.sources.delete(id);
  }

  async findLeadByFingerprint(fingerprint: string): Promise<Lead | null> {
    const id = this.leadsByFingerprint.get(fingerprint);
    if (!id) return null;
    return this.getLead(id);
  }

  async getLead(id: string): Promise<Lead | null> {
    const lead = this.leads.get(id);
    if (!lead) return null;
    return {
      ...lead,
      votes_up: lead.votes_up ?? 0,
      votes_down: lead.votes_down ?? 0,
      votes_scam: lead.votes_scam ?? 0,
      votes_closed: lead.votes_closed ?? 0,
    };
  }

  async findRecentByTitleKey(titleKey: string, city: string | undefined, sinceIso: string): Promise<Lead | null> {
    const candidates = Array.from(this.leads.values())
      .filter((lead) => {
        if (lead.titleKey !== titleKey) return false;
        if (city && lead.city !== city) return false;
        // Without a city, match any city (Postgres parity): ingest's employer
        // check already guards cross-company merges.
        return lead.createdAt >= sinceIso;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const cand = candidates[0];
    if (!cand) return null;
    return {
      ...cand,
      votes_up: cand.votes_up ?? 0,
      votes_down: cand.votes_down ?? 0,
      votes_scam: cand.votes_scam ?? 0,
      votes_closed: cand.votes_closed ?? 0,
    };
  }

  async mergeLeadContacts(leadId: string, contacts: Contact[]): Promise<void> {
    const lead = this.leads.get(leadId);
    if (lead && contacts.length) lead.contacts = mergeContacts(lead.contacts ?? [], contacts);
  }

  async findLeadByCanonicalUrl(canonicalUrl: string): Promise<Lead | null> {
    for (const lead of this.leads.values()) if (lead.canonicalUrl === canonicalUrl) return { ...lead };
    return null;
  }

  async listRecentSketches(sinceIso: string, limit: number): Promise<Array<{ id: string; createdAt: string; minhash: string }>> {
    return [...this.leads.values()]
      .filter((l) => l.minhash_sketch && l.createdAt >= sinceIso)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit)
      .map((l) => ({ id: l.id, createdAt: l.createdAt, minhash: l.minhash_sketch! }));
  }

  async listRecentByTitleKey(titleKey: string, sinceIso: string, limit: number): Promise<Lead[]> {
    return [...this.leads.values()]
      .filter((l) => l.titleKey === titleKey && l.createdAt >= sinceIso)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  private bands = new Map<string, Map<string, string>>();

  async saveLeadBands(leadId: string, bands: string[], createdAt: string): Promise<void> {
    for (const band of bands) {
      const ids = this.bands.get(band) ?? new Map<string, string>();
      ids.set(leadId, createdAt);
      this.bands.set(band, ids);
    }
  }

  async findBandCandidates(bands: string[], sinceIso: string, limit: number): Promise<Array<{ id: string; minhash: string }>> {
    const ids = new Set<string>();
    for (const band of bands) for (const [id, at] of this.bands.get(band) ?? []) if (at >= sinceIso) ids.add(id);
    return [...ids].slice(0, limit).flatMap((id) => {
      const minhash = this.leads.get(id)?.minhash_sketch;
      return minhash ? [{ id, minhash }] : [];
    });
  }

  async pruneLeadBands(beforeIso: string): Promise<number> {
    let removed = 0;
    for (const [band, ids] of this.bands) {
      for (const [id, at] of ids) if (at < beforeIso) { ids.delete(id); removed++; }
      if (!ids.size) this.bands.delete(band);
    }
    return removed;
  }

  async hasLeadBands(): Promise<boolean> {
    return this.bands.size > 0;
  }

  private sightings = new Map<string, LeadSighting[]>();

  async addLeadSighting(sighting: LeadSighting): Promise<void> {
    const list = this.sightings.get(sighting.leadId) ?? [];
    if (list.some((s) => s.url === sighting.url && s.sourceId === sighting.sourceId)) return;
    list.push({ ...sighting, seenAt: sighting.seenAt ?? new Date().toISOString() });
    this.sightings.set(sighting.leadId, list);
  }

  async listLeadSightings(leadId: string): Promise<LeadSighting[]> {
    return [...(this.sightings.get(leadId) ?? [])];
  }

  private fxRates: Record<string, Record<string, number>> = {};

  async listFxRates(): Promise<Record<string, Record<string, number>>> {
    return { ...this.fxRates };
  }

  async saveFxRates(month: string, rates: Record<string, number>): Promise<void> {
    this.fxRates[month] = rates;
  }

  async findRecentByContacts(contacts: Contact[], sinceIso: string, limit = 20): Promise<Lead[]> {
    if (!contacts.length) return [];
    const wanted = new Set(contacts.map(contactKey));
    const since = Date.parse(sinceIso);
    return [...this.leads.values()]
      .filter((l) => Date.parse(l.createdAt) >= since && (l.contacts ?? []).some((c) => wanted.has(contactKey(c))))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async insertLead(lead: Lead): Promise<boolean> {
    if (this.leadsByFingerprint.has(lead.fingerprint)) {
      return false;
    }
    if (lead.externalId && this.leadsByExternal.has(`${lead.sourceId}:${lead.externalId}`)) {
      return false;
    }
    const storedLead: Lead = {
      ...lead,
      state: lead.state ?? 'active',
      votes_up: lead.votes_up ?? 0,
      votes_down: lead.votes_down ?? 0,
      votes_scam: lead.votes_scam ?? 0,
      votes_closed: lead.votes_closed ?? 0,
    };
    (storedLead as any).baseScore = lead.score;
    this.leads.set(lead.id, storedLead);
    this.leadsByFingerprint.set(lead.fingerprint, lead.id);
    if (lead.externalId) {
      this.leadsByExternal.set(`${lead.sourceId}:${lead.externalId}`, lead.id);
    }
    return true;
  }

  async listHashTitledLeads(limit: number): Promise<Lead[]> {
    return [...this.leads.values()].filter((l) => /^\s*#/.test(l.title)).slice(0, limit).map((l) => ({ ...l }));
  }

  async listTitleKeys(afterId: string | null, limit: number): Promise<Array<{ id: string; title: string; titleKey: string }>> {
    return [...this.leads.values()]
      .filter((l) => afterId === null || l.id > afterId)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
      .map((l) => ({ id: l.id, title: l.title, titleKey: l.titleKey }));
  }

  private openVacancies(): Lead[] {
    return [...this.leads.values()].filter((l) => l.companyKey && l.type === 'job' && (l.state ?? 'active') === 'active' && l.status !== 'rejected');
  }

  async listEmployers(options: { limit: number; minPosts: number; query?: string; offset?: number }): Promise<EmployerSummary[]> {
    const groups = new Map<string, Lead[]>();
    for (const lead of this.openVacancies()) {
      const list = groups.get(lead.companyKey!);
      if (list) list.push(lead);
      else groups.set(lead.companyKey!, [lead]);
    }
    const wanted = options.query?.toLowerCase();
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    return [...groups.entries()]
      .filter(([, leads]) => leads.length >= options.minPosts && (!wanted || leads.some((l) => l.company?.toLowerCase().includes(wanted))))
      .map(([key, leads]) => ({
        key,
        name: leads[0]!.company ?? key,
        active: leads.length,
        lastAt: leads.map((l) => l.createdAt).sort().at(-1)!,
      }))
      .sort((a, b) => b.active - a.active || a.key.localeCompare(b.key))
      .slice(offset, offset + options.limit);
  }

  async listEmployerLeads(key: string, limit: number): Promise<Lead[]> {
    return this.openVacancies()
      .filter((l) => l.companyKey === key)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((l) => ({ ...l }));
  }

  async countEmployerLeads(key: string): Promise<number> {
    return this.openVacancies().filter((l) => l.companyKey === key).length;
  }

  async getSourceQuality(days: number): Promise<Map<string, SourceQualityInput>> {
    const since = new Date(Date.now() - days * 86_400_000).toISOString();
    const result = new Map<string, SourceQualityInput>();
    for (const source of this.sources.values()) {
      const leads = [...this.leads.values()].filter((l) => l.sourceId === source.id && l.createdAt >= since);
      result.set(source.id, {
        runs: 0, failedRuns: 0, rejected: 0, inserted: leads.length,
        closed: leads.filter((l) => l.state === 'closed').length,
        jobs: leads.filter((l) => l.type === 'job').length,
        withEmployer: leads.filter((l) => l.type === 'job' && l.companyKey).length,
        withPay: leads.filter((l) => l.budget !== undefined || l.rawSalary).length,
        fullText: leads.filter((l) => l.text.length >= 300).length,
        useful: leads.reduce((sum, l) => sum + (l.votes_up ?? 0), 0),
        junk: leads.reduce((sum, l) => sum + (l.votes_down ?? 0), 0),
        scam: leads.reduce((sum, l) => sum + (l.votes_scam ?? 0), 0),
      });
    }
    return result;
  }

  private labels = new Map<string, string>();
  private modelDecisions = new Map<string, ModelDecision>();

  async listLeadsToDecide(limit: number): Promise<Array<{ id: string; title: string; text: string }>> {
    return [...this.leads.values()]
      .filter(
        (l) =>
          !this.modelDecisions.has(l.id) &&
          l.status !== 'rejected' &&
          (l.state ?? 'active') === 'active' &&
          !l.archivedAt &&
          l.sourceRef?.visibility !== 'private' &&
          this.sources.get(l.sourceId)?.config.userTelegram !== true,
      )
      .slice(0, limit)
      .map((l) => ({ id: l.id, title: l.title, text: l.text }));
  }

  async saveModelDecision(decision: ModelDecision): Promise<void> {
    this.modelDecisions.set(decision.leadId, decision);
  }

  async decisionStats(): Promise<{ total: number; tokens: number; byKind: Record<string, number>; closed: number; scam: number; lastAt?: string }> {
    const all = [...this.modelDecisions.values()];
    const byKind: Record<string, number> = {};
    for (const d of all) byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
    return {
      total: all.length, tokens: all.reduce((sum, d) => sum + d.tokens, 0), byKind,
      closed: all.filter((d) => d.closed >= 0.5).length, scam: all.filter((d) => d.scam >= 0.5).length,
      lastAt: all.map((d) => d.decidedAt).sort().at(-1),
    };
  }

  async listDecisionDisagreements(limit: number): Promise<Array<{ lead: Lead; decision: ModelDecision; reason: string }>> {
    return [...this.modelDecisions.values()].flatMap((decision) => {
      const lead = this.leads.get(decision.leadId);
      const reason = lead && !this.labels.has(lead.id) ? disagreement(decision, lead) : undefined;
      return lead && reason ? [{ lead: { ...lead }, decision, reason }] : [];
    }).slice(0, limit);
  }

  async listDecisionsToApply(limit: number): Promise<Array<{ decision: ModelDecision; score: number }>> {
    return [...this.modelDecisions.values()].flatMap((decision) => {
      const lead = this.leads.get(decision.leadId);
      return lead && !decision.applied && !decision.overruled && (lead.state ?? 'active') === 'active' ? [{ decision, score: lead.score }] : [];
    }).slice(0, limit);
  }

  async markDecisionApplied(leadId: string, applied: string): Promise<void> {
    const decision = this.modelDecisions.get(leadId);
    if (decision) decision.applied = applied;
  }

  async applyLeadDirection(leadId: string, direction: string): Promise<void> {
    const lead = this.leads.get(leadId);
    if (lead && (!lead.direction || lead.direction === '' || lead.direction === 'other')) lead.direction = direction;
  }

  async applyLeadGrade(leadId: string, grade: string): Promise<void> {
    const lead = this.leads.get(leadId);
    if (lead && (!lead.grade || lead.grade === '')) lead.grade = grade;
  }

  async applyLeadWorkplace(leadId: string, workplaceType: 'remote' | 'hybrid' | 'onsite', isRemote: boolean): Promise<void> {
    const lead = this.leads.get(leadId);
    if (lead && lead.workplaceType == null) {
      lead.workplaceType = workplaceType;
      lead.isRemote = isRemote;
    }
  }

  async applyDirectionsFromDecisions(minConfidence = 0.8): Promise<number> {
    let n = 0;
    for (const decision of this.modelDecisions.values()) {
      if (decision.overruled || !decision.direction || decision.direction === 'other') continue;
      if ((decision.directionConfidence ?? 0) < minConfidence) continue;
      const lead = this.leads.get(decision.leadId);
      if (!lead || (lead.direction && lead.direction !== '' && lead.direction !== 'other')) continue;
      lead.direction = decision.direction;
      n++;
    }
    return n;
  }

  async applyGradesFromDecisions(): Promise<number> {
    let n = 0;
    for (const decision of this.modelDecisions.values()) {
      if (decision.overruled || !decision.grade || !['intern', 'junior', 'middle', 'senior', 'lead'].includes(decision.grade)) continue;
      const lead = this.leads.get(decision.leadId);
      if (!lead || (lead.grade && lead.grade !== '')) continue;
      lead.grade = decision.grade;
      n++;
    }
    return n;
  }

  async listAppliedDecisions(limit: number): Promise<Array<{ lead: Lead; decision: ModelDecision }>> {
    return [...this.modelDecisions.values()].flatMap((decision) => {
      const lead = this.leads.get(decision.leadId);
      return lead && decision.applied && decision.applied !== 'scored' && !decision.overruled ? [{ lead: { ...lead }, decision }] : [];
    }).slice(0, limit);
  }

  async overruleDecision(leadId: string): Promise<void> {
    const decision = this.modelDecisions.get(leadId);
    if (decision) decision.overruled = true;
    if (this.decisions.get(leadId)?.decidedBy === 'model') this.decisions.delete(leadId);
    const lead = this.leads.get(leadId);
    if (lead) lead.state = 'active';
    this.labels.set(leadId, 'good');
  }

  async listLeadsToEnrich(limit: number, hosts: string[], shortText: number): Promise<Array<{ id: string; url: string; text: string }>> {
    return [...this.leads.values()].filter((l) => {
      const host = l.url ? new URL(l.url).hostname.replace(/^www\./, '') : '';
      return hosts.includes(host) && l.text.length < shortText && !(l.metadata as Record<string, unknown> | undefined)?.enrichedAt;
    }).slice(0, limit).map((l) => ({ id: l.id, url: l.url!, text: l.text }));
  }

  async saveLeadEnrichment(id: string, text?: string): Promise<void> {
    const lead = this.leads.get(id);
    if (!lead) return;
    if (text) lead.text = text;
    lead.metadata = { ...lead.metadata, enrichedAt: new Date().toISOString() };
  }

  async saveLeadVisaSponsor(id: string, note: VisaSponsorNote): Promise<void> {
    const lead = this.leads.get(id);
    if (!lead) return;
    lead.metadata = { ...(lead.metadata ?? {}), visaSponsor: note };
  }

  private reviews = new Map<string, Map<number, LeadReview>>();

  async nextLeadToReview(userId: number, options: { direction?: string; bucket: ReviewBucket }): Promise<Lead | null> {
    const lead = [...this.leads.values()].find((l) => (l.state ?? 'active') === 'active' && l.status !== 'rejected'
      && (!options.direction || l.direction === options.direction) && !this.reviews.get(l.id)?.has(userId));
    return lead ? { ...lead } : null;
  }

  async saveLeadReview(review: LeadReview): Promise<void> {
    const votes = this.reviews.get(review.leadId) ?? new Map<number, LeadReview>();
    votes.set(review.userId, review);
    this.reviews.set(review.leadId, votes);
  }

  async deleteLeadReview(leadId: string, userId: number): Promise<void> {
    this.reviews.get(leadId)?.delete(userId);
  }

  async listReviewedLeads(limit: number): Promise<Array<{ lead: Lead; verdicts: string[] }>> {
    return [...this.reviews.entries()].flatMap(([id, votes]) => {
      const lead = this.leads.get(id);
      const verdicts = [...votes.values()].map((v) => v.verdict as string).filter((v) => v !== 'unsure');
      return lead && verdicts.length >= 3 && !this.labels.has(id) ? [{ lead: { ...lead }, verdicts }] : [];
    }).slice(0, limit);
  }

  async reviewIssuesBySource(): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const [id, votes] of this.reviews) {
      // Reviews outlive their lead row; the snapshot carries the source then.
      const source = this.leads.get(id)?.sourceId ?? [...votes.values()].find((v) => v.sourceId)?.sourceId;
      if (!source) continue;
      const flagged = [...votes.values()].filter((v) => v.issues.length).length;
      if (flagged) counts.set(source, (counts.get(source) ?? 0) + flagged);
    }
    return counts;
  }

  async listReviewNotes(limit: number): Promise<Array<{ leadId: string; title: string; source: string; issues: string[]; note?: string }>> {
    return [...this.reviews.values()].flatMap((votes) => [...votes.values()]).filter((v) => v.issues.length || v.note).slice(0, limit).map((v) => {
      const lead = this.leads.get(v.leadId);
      return {
        leadId: v.leadId,
        title: lead?.title ?? v.titleSnapshot ?? '',
        source: (lead && this.sources.get(lead.sourceId)?.title) ?? (v.sourceId ? this.sources.get(v.sourceId)?.title : undefined) ?? '',
        issues: v.issues,
        note: v.note,
      };
    });
  }

  async reviewStats(userId?: number): Promise<{ total: number; reviewers: number; mine: number }> {
    const all = [...this.reviews.values()].flatMap((votes) => [...votes.values()].filter((v) => v.verdict !== 'unsure').map((v) => v.userId));
    return { total: all.length, reviewers: new Set(all).size, mine: all.filter((id) => id === userId).length };
  }

  async listLabelledDecisions(): Promise<LabelledDecision[]> {
    return [...this.labels.entries()].flatMap(([id, verdict]) => {
      const decision = this.modelDecisions.get(id);
      return decision ? [{ verdict, type: this.leads.get(id)?.type, kind: decision.kind, kindConfidence: decision.kindConfidence, closed: decision.closed, scam: decision.scam }] : [];
    });
  }

  async nextLeadToLabel(): Promise<Lead | null> {
    const open = [...this.leads.values()].filter((l) => l.status !== 'rejected' && !this.labels.has(l.id));
    return open[0] ? { ...open[0] } : null;
  }

  async saveLeadLabel(id: string, verdict: string): Promise<void> {
    this.labels.set(id, verdict);
  }

  async listDirections(): Promise<Array<{ slug: string; total: number }>> {
    const counts = new Map<string, number>();
    for (const lead of this.leads.values()) if (lead.direction && (lead.state ?? 'active') === 'active') counts.set(lead.direction, (counts.get(lead.direction) ?? 0) + 1);
    return [...counts.entries()].map(([slug, total]) => ({ slug, total })).sort((a, b) => b.total - a.total);
  }

  async listGrades(): Promise<Array<{ slug: string; total: number }>> {
    const counts = new Map<string, number>();
    for (const lead of this.leads.values()) {
      if (lead.grade && (lead.state ?? 'active') === 'active' && lead.status !== 'rejected') {
        counts.set(lead.grade, (counts.get(lead.grade) ?? 0) + 1);
      }
    }
    return [...counts.entries()].map(([slug, total]) => ({ slug, total })).sort((a, b) => b.total - a.total);
  }

  async listTopSkills(limit = 40): Promise<Array<{ name: string; total: number }>> {
    const counts = new Map<string, number>();
    for (const lead of this.leads.values()) {
      if ((lead.state ?? 'active') === 'active' && lead.status !== 'rejected' && lead.skills) {
        for (const skill of lead.skills) counts.set(skill, (counts.get(skill) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([name, total]) => ({ name, total }));
  }

  async listLeadsForDirections(afterId: string | null, limit: number): Promise<Lead[]> {
    return [...this.leads.values()].filter((l) => afterId === null || l.id > afterId).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, limit).map((l) => ({ ...l }));
  }

  async setLeadDirection(id: string, direction: string): Promise<void> {
    const lead = this.leads.get(id);
    if (lead) lead.direction = direction;
  }

  async labelStats(): Promise<Record<string, number>> {
    const stats: Record<string, number> = {};
    for (const verdict of this.labels.values()) stats[verdict] = (stats[verdict] ?? 0) + 1;
    return stats;
  }

  async employerName(key: string): Promise<string | null> {
    return [...this.leads.values()].find((l) => l.companyKey === key)?.company ?? null;
  }

  async listLeadsForEmployers(afterId: string | null, limit: number): Promise<EmployerRow[]> {
    return [...this.leads.values()]
      .filter((l) => afterId === null || l.id > afterId)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
      .map((l) => ({
        id: l.id, type: l.type ?? 'gig', author: l.author, text: l.text,
        sourceKind: this.sources.get(l.sourceId)?.kind, company: l.company, companyKey: l.companyKey,
      }));
  }

  async setLeadEmployer(id: string, company: string | undefined, companyKey: string | undefined): Promise<void> {
    const lead = this.leads.get(id);
    if (lead) {
      lead.company = company;
      lead.companyKey = companyKey;
    }
  }

  async updateLeadTitleKey(id: string, titleKey: string): Promise<void> {
    const lead = this.leads.get(id);
    if (lead) lead.titleKey = titleKey;
  }

  async updateLeadTitle(id: string, title: string, titleKey: string, previousTitle: string): Promise<boolean> {
    const lead = this.leads.get(id);
    if (!lead) return false;
    lead.title = title;
    lead.titleKey = titleKey;
    lead.metadata = { ...(lead.metadata ?? {}), retitle_from: previousTitle.slice(0, 200) };
    return true;
  }

  async updateLeadScore(id: string, baseScore: number): Promise<number | undefined> {
    const lead = this.leads.get(id);
    if (!lead) return undefined;
    const { score } = recalculateVoteScoreAndStatus(lead.status, baseScore, {
      useful: lead.votes_up ?? 0,
      junk: lead.votes_down ?? 0,
      scam: lead.votes_scam ?? 0,
      closed: lead.votes_closed ?? 0,
    });
    (lead as any).baseScore = baseScore;
    lead.score = score;
    return score;
  }

  async updateLeadStatus(id: string, status: LeadStatus, deliveredAt?: string, scoreDelta?: number): Promise<void> {
    const lead = this.leads.get(id);
    if (lead) {
      lead.status = status;
      if (deliveredAt !== undefined) {
        lead.deliveredAt = deliveredAt;
      }
      if (typeof scoreDelta === 'number') {
        lead.score += scoreDelta;
        (lead as any).baseScore = lead.score;
      }
    }
  }

  async markLeadConfirmed(id: string, at: string): Promise<void> {
    const lead = this.leads.get(id);
    if (lead && !lead.confirmedAt) lead.confirmedAt = at;
  }

  async updateLeadStatusAndReasons(id: string, status: LeadStatus, reasons: string[]): Promise<void> {
    const lead = this.leads.get(id);
    if (lead) {
      lead.status = status;
      lead.reasons = reasons;
    }
  }

  async getFlowStats(days: number): Promise<SourceFlowStats[]> {
    const now = Date.now();
    const recentSince = new Date(now - days * 86_400_000).toISOString();
    const prevSince = new Date(now - 2 * days * 86_400_000).toISOString();
    const agg = (arr: RunRecord[]) => ({
      runs: arr.length,
      errors: arr.filter((r) => Boolean(r.error)).length,
      inserted: arr.reduce((acc, r) => acc + r.inserted, 0),
    });
    const sources = await this.listSources();
    return sources.map((source) => {
      const window = this.runs.filter((r) => r.sourceId === source.id && r.startedAt >= prevSince);
      return {
        sourceId: source.id,
        title: source.title,
        enabled: source.enabled,
        recent: agg(window.filter((r) => r.startedAt >= recentSince)),
        previous: agg(window.filter((r) => r.startedAt < recentSince)),
      };
    });
  }

  private checkedAt = new Map<string, number>();

  async listLeadsToCheck(options: { hosts: string[]; limit: number; createdAfter: string; now?: Date }): Promise<Array<Pick<Lead, 'id' | 'url' | 'createdAt' | 'type'>>> {
    const now = (options.now ?? new Date()).getTime();
    const hosts = new Set(options.hosts);
    const hour = 3600_000;
    return Array.from(this.leads.values())
      .filter((l) => {
        if ((l.state ?? 'active') !== 'active' || !l.url || l.createdAt < options.createdAfter) return false;
        let host: string;
        try {
          host = new URL(l.url).hostname.toLowerCase();
        } catch {
          return false;
        }
        if (!hosts.has(host)) return false;
        const checked = this.checkedAt.get(l.id);
        if (checked === undefined) return true;
        const age = now - Date.parse(l.createdAt);
        const every = age < 48 * hour ? 6 * hour : age < 7 * 24 * hour ? 24 * hour : 72 * hour;
        return now - checked >= every;
      })
      .sort((a, b) => (this.checkedAt.get(a.id) ?? -1) - (this.checkedAt.get(b.id) ?? -1) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit)
      .map((l) => ({ id: l.id, url: l.url, createdAt: l.createdAt, type: l.type }));
  }

  async markLeadChecked(id: string, at: Date = new Date()): Promise<void> {
    this.checkedAt.set(id, at.getTime());
  }

  async updateLeadQuality(id: string, type: LeadType, flags: string[]): Promise<void> {
    const lead = this.leads.get(id);
    if (!lead) return;
    lead.type = type;
    const metadata = { ...(lead.metadata ?? {}) };
    if (flags.length) metadata.qualityFlags = flags;
    else delete metadata.qualityFlags;
    lead.metadata = metadata;
  }

  async sourceActivity(options: { sourceId: string; byChannel?: boolean }): Promise<SourceActivity[]> {
    const now = Date.now();
    const rows = new Map<string, SourceActivity>();
    for (const lead of this.leads.values()) {
      if (lead.sourceId !== options.sourceId) continue;
      const key = options.byChannel ? (lead.sourceRef?.channelTitle ?? '') : '';
      const row = rows.get(key) ?? { title: key || undefined, day: 0, week: 0, total: 0 };
      const age = now - Date.parse(lead.createdAt);
      row.total++;
      if (age < 86_400_000) row.day++;
      if (age < 7 * 86_400_000) row.week++;
      if (!row.lastAt || lead.createdAt > row.lastAt) row.lastAt = lead.createdAt;
      rows.set(key, row);
    }
    return [...rows.values()].sort((a, b) => b.week - a.week || b.total - a.total).slice(0, 30);
  }

  async updateLeadMoney(id: string, money: LeadMoney): Promise<void> {
    const lead = this.leads.get(id);
    if (!lead) return;
    const { budget, rawSalary, normalizedUsdMin, normalizedUsdMax, skills } = money;
    Object.assign(lead, {
      budget,
      rawSalary,
      normalizedUsdMin,
      normalizedUsdMax,
      skills,
      currency: money.currency ?? lead.currency,
      paymentPeriod: money.paymentPeriod ?? lead.paymentPeriod,
      city: money.city ?? lead.city,
    });
  }

  async updateLeadState(id: string, state: LeadState): Promise<void> {
    const lead = this.leads.get(id);
    if (lead) {
      lead.state = state;
    }
  }

  async listBoardLeads(options: { sourceId: string; externalIdPrefix: string; createdAfter: string; limit: number }): Promise<Array<Pick<Lead, 'id' | 'externalId' | 'state'>>> {
    // Newest first, like PostgreSQL's ORDER BY created_at DESC LIMIT n.
    const matched: Lead[] = [];
    for (const lead of this.leads.values()) {
      if (lead.sourceId !== options.sourceId || !lead.externalId?.startsWith(options.externalIdPrefix)) continue;
      if (lead.createdAt < options.createdAfter) continue;
      matched.push(lead);
    }
    return matched
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit)
      .map((lead) => ({ id: lead.id, externalId: lead.externalId, state: lead.state ?? 'active' }));
  }

  async saveLeadFacts(id: string, facts: PageFacts, fill: LeadFactsFill): Promise<void> {
    const lead = this.leads.get(id);
    if (!lead) return;
    lead.metadata = { ...(lead.metadata ?? {}), facts };
    if (!lead.author && fill.author) lead.author = fill.author;
    const hasPay = fill.normalizedUsdMin !== undefined || fill.normalizedUsdMax !== undefined;
    if (hasPay && lead.normalizedUsdMin === undefined && lead.normalizedUsdMax === undefined) {
      Object.assign(lead, {
        budget: fill.budget,
        currency: fill.currency ?? 'RUB',
        paymentPeriod: fill.paymentPeriod ?? 'monthly',
        rawSalary: fill.rawSalary,
        normalizedUsdMin: fill.normalizedUsdMin,
        normalizedUsdMax: fill.normalizedUsdMax,
      });
    }
  }

  async listLeadsForResearch(options: { from: string; to: string; limit: number; afterId?: string }): Promise<Lead[]> {
    const afterId = options.afterId;
    return Array.from(this.leads.values())
      .filter((l) => {
        const at = l.publishedAt ?? l.createdAt;
        return at >= options.from && at < options.to
          && l.state !== 'hidden_junk' && l.state !== 'hidden_scam'
          && l.status !== 'rejected' && l.status !== 'failed'
          && !['channel_ad', 'digest', 'mlm'].some((flag) => (l.metadata?.qualityFlags as string[] | undefined)?.includes(flag))
          && (!afterId || l.id > afterId);
      })
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, options.limit)
      .map((l) => ({ ...l, text: researchTextHead(l.text, this.sources.get(l.sourceId)?.kind), seenBy: (this.sightings.get(l.id) ?? []).map((s) => s.sourceId) }));
  }

  private researchDaily = new Map<string, ResearchDailyRow[]>();

  async saveResearchDaily(day: string, rows: ResearchDailyRow[]): Promise<void> {
    this.researchDaily.set(day, rows.map((r) => ({ ...r, day })));
  }

  async listResearchDaily(from: string, to: string): Promise<ResearchDailyRow[]> {
    return [...this.researchDaily.entries()]
      .filter(([day]) => day >= from.slice(0, 10) && day < to.slice(0, 10))
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([, rows]) => rows);
  }

  async lastResearchDay(): Promise<string | undefined> {
    return [...this.researchDaily.keys()].sort().at(-1);
  }

  async listLeadsForModel(options: { limit: number; since: string; version: number; withPayFirst?: boolean }): Promise<Array<Pick<Lead, 'id' | 'title' | 'text' | 'type'>>> {
    const version = (l: Lead): number => Number((l.metadata?.model as { v?: number } | undefined)?.v ?? 0);
    const noPay = (l: Lead): number => (l.normalizedUsdMin === undefined && l.normalizedUsdMax === undefined ? 1 : 0);
    const money = (l: Lead): boolean => /(?:₽|\$|€|руб|usd|eur|оклад|бюджет|з[./\s]?п\b|тысяч|\d[\d\s\u00a0]{2,}[кk]\b)/i.test(`${l.title}\n${l.text}`);
    const rank = (l: Lead): number => (l.type === 'gig' ? 0 : 2) + (/[А-Яа-яЁё]/.test(l.title) ? 0 : 1);
    return Array.from(this.leads.values())
      .filter((l) => l.createdAt >= options.since && l.state !== 'hidden_junk' && l.state !== 'hidden_scam'
        && l.status !== 'rejected' && l.status !== 'failed' && version(l) < options.version
        && (options.withPayFirst || (noPay(l) === 1 && money(l))))
      .sort((a, b) => rank(a) - rank(b) || (options.withPayFirst ? noPay(a) - noPay(b) : noPay(b) - noPay(a)) || b.createdAt.localeCompare(a.createdAt))
      .slice(0, options.limit)
      .map((l) => ({ id: l.id, title: l.title, text: l.text.slice(0, 2500), type: l.type }));
  }

  async saveLeadModelFacts(id: string, stored: unknown, options?: { applyToLead?: boolean }): Promise<void> {
    const lead = this.leads.get(id);
    if (!lead) return;
    lead.metadata = { ...(lead.metadata ?? {}), model: stored };
    const rawStored = stored as { facts?: ModelFacts } | undefined;
    const facts = rawStored?.facts;
    if (facts && facts.confidence >= MIN_CONFIDENCE && facts.isPost === false) {
      if (lead.status === 'new' || lead.status === 'delivered') {
        lead.status = 'rejected';
      }
      const reason = `model:not_a_post:${facts.confidence.toFixed(2)}`;
      if (!lead.reasons.some((r) => r.startsWith('model:not_a_post'))) {
        lead.reasons = [...lead.reasons, reason];
      }
      return;
    }
    if (options?.applyToLead && facts && facts.confidence >= MIN_CONFIDENCE && facts.isPost !== false) {
      if (facts.skills && Array.isArray(facts.skills) && facts.skills.length > 0) {
        const merged = Array.from(
          new Set([
            ...(lead.skills ?? []),
            ...facts.skills.map((s) => (typeof s === 'string' ? s.trim() : '')).filter((s) => s.length > 0 && s.length <= 40),
          ]),
        );
        lead.skills = merged.slice(0, 15);
      }
      if (facts.currency && (facts.payMin || facts.payMax) && lead.normalizedUsdMin === undefined && lead.normalizedUsdMax === undefined) {
        const periodSuffix =
          facts.period === 'hour'
            ? ' per hour'
            : facts.period === 'year'
              ? ' per year'
              : facts.period === 'project'
                ? ' fixed'
                : '';
        const rawSalaryStr = `${facts.payMin ?? ''}${facts.payMax && facts.payMax !== facts.payMin ? `–${facts.payMax}` : ''} ${facts.currency}${periodSuffix}`.trim();
        const salaryInfo = normalizeSalary({
          text: '',
          rawSalary: rawSalaryStr,
          budget: facts.payMax ?? facts.payMin,
          currency: facts.currency,
          type: facts.postType ?? lead.type,
        });
        if (!salaryInfo.implausible && (salaryInfo.normalizedUsdMin !== undefined || salaryInfo.normalizedUsdMax !== undefined)) {
          if (lead.budget === undefined) lead.budget = facts.payMax ?? facts.payMin;
          lead.currency = salaryInfo.currency ?? facts.currency;
          lead.paymentPeriod = salaryInfo.paymentPeriod ?? 'monthly';
          if (!lead.rawSalary) lead.rawSalary = salaryInfo.rawSalary ?? rawSalaryStr;
          lead.normalizedUsdMin = salaryInfo.normalizedUsdMin;
          lead.normalizedUsdMax = salaryInfo.normalizedUsdMax;
        }
      }
      if (facts.company && !lead.company) lead.company = facts.company.trim().slice(0, 120);
      if (facts.city && !lead.city) lead.city = facts.city.trim().slice(0, 60);
      if (facts.remote === true) {
        lead.isRemote = true;
        if (!lead.workplaceType) lead.workplaceType = 'remote';
      }
      if (facts.role && (!lead.direction || lead.direction === 'other')) {
        lead.direction = facts.role;
      }
    }
  }

  private researchSnapshots = new Map<string, { report: unknown; createdAt: string }>();

  async getResearchSnapshot(period: string): Promise<{ report: unknown; createdAt: string } | null> {
    return this.researchSnapshots.get(period) ?? null;
  }

  async saveResearchSnapshot(period: string, report: unknown): Promise<void> {
    this.researchSnapshots.set(period, { report, createdAt: new Date().toISOString() });
  }

  async listResearchSnapshots(): Promise<Array<{ period: string; createdAt: string }>> {
    return Array.from(this.researchSnapshots, ([period, v]) => ({ period, createdAt: v.createdAt })).sort((a, b) => b.period.localeCompare(a.period));
  }

  async recordVote(
    leadId: string,
    signal: 'useful' | 'junk' | 'scam' | 'closed',
    weight = 1.0,
    subnet?: string,
  ): Promise<{
    votes_up: number;
    votes_down: number;
    votes_scam: number;
    votes_closed: number;
    score: number;
  }> {
    const lead = this.leads.get(leadId);
    if (!lead) {
      throw new Error(`Lead not found: ${leadId}`);
    }

    // Anti-snipe: single /24 subnet can only strike scam once
    if (signal === 'scam' && subnet) {
      const meta = lead.metadata ?? {};
      const scamSubnets = Array.isArray(meta.scam_subnets) ? (meta.scam_subnets as string[]) : [];
      if (scamSubnets.includes(subnet)) {
        return {
          votes_up: lead.votes_up ?? 0,
          votes_down: lead.votes_down ?? 0,
          votes_scam: lead.votes_scam ?? 0,
          votes_closed: lead.votes_closed ?? 0,
          score: lead.score,
        };
      }
      scamSubnets.push(subnet);
      lead.metadata = { ...meta, scam_subnets: scamSubnets };
    }

    const w = typeof weight === 'number' && Number.isFinite(weight) && weight > 0 ? weight : 1.0;
    let votes_up = lead.votes_up ?? 0;
    let votes_down = lead.votes_down ?? 0;
    let votes_scam = lead.votes_scam ?? 0;
    let votes_closed = lead.votes_closed ?? 0;

    if (signal === 'useful') votes_up += w;
    else if (signal === 'junk') votes_down += w;
    else if (signal === 'scam') votes_scam += w;
    else if (signal === 'closed') votes_closed += w;

    votes_up = Number(votes_up.toFixed(4));
    votes_down = Number(votes_down.toFixed(4));
    votes_scam = Number(votes_scam.toFixed(4));
    votes_closed = Number(votes_closed.toFixed(4));

    const baseScore = (lead as any).baseScore ?? lead.score;
    const { score: newScore, status: newStatus } = recalculateVoteScoreAndStatus(
      lead.status,
      baseScore,
      { useful: votes_up, junk: votes_down, scam: votes_scam, closed: votes_closed },
    );

    lead.votes_up = votes_up;
    lead.votes_down = votes_down;
    lead.votes_scam = votes_scam;
    lead.votes_closed = votes_closed;
    lead.score = newScore;
    lead.status = newStatus;

    return {
      votes_up,
      votes_down,
      votes_scam,
      votes_closed,
      score: newScore,
    };
  }

  async listLeads(options: ListLeadsOptions = {}): Promise<Lead[]> {
    return this.queryLeads(options);
  }

  async listLeadsForSitemap(options: { createdAfter?: string; createdBefore?: string } = {}): Promise<SitemapLeadRef[]> {
    const { createdAfter: after, createdBefore: before } = options;
    return [...this.leads.values()]
      .filter((lead) => (lead.state ?? 'active') === 'active' && lead.status !== 'rejected')
      .filter((lead) => !after || lead.createdAt >= after)
      .filter((lead) => !before || lead.createdAt <= before)
      .map((lead) => {
        const source = this.sources.get(lead.sourceId);
        const companies = source?.config.companies;
        return {
          id: lead.id,
          createdAt: lead.createdAt,
          type: lead.type,
          state: lead.state,
          status: lead.status,
          score: lead.score,
          company: lead.company,
          author: lead.author,
          budget: lead.budget,
          skills: lead.skills,
          city: lead.city,
          isRemote: lead.isRemote,
          workplaceType: lead.workplaceType,
          sourceKind: source?.kind,
          atsCompanies: source?.kind === 'ats' && Array.isArray(companies)
            ? companies.filter((entry): entry is string => typeof entry === 'string')
            : undefined,
          textLength: rawBodyLength(lead.text),
        };
      });
  }

  private queryLeads(options: FeedOptions, feedOnly = false, countOnly = false): Lead[] {
    let result = Array.from(this.leads.values());
    // Soft archive: hidden leads stay for statistics, the public surface does not see them.
    result = result.filter((l) => !l.archivedAt);
    if (options.createdBefore) {
      const cutoff = options.createdBefore;
      result = result.filter((l) => l.createdAt <= cutoff);
    }
    if (feedOnly) {
      // Leads rejected by the pipeline rules stay with the operator, not in the public feed.
      result = result.filter((l) => (l.state ?? 'active') === 'active' && l.status !== 'rejected');
      if (options.maxAgeDays) {
        const { gig, job } = options.maxAgeDays;
        const now = Date.now();
        result = result.filter((l) => now - Date.parse(l.createdAt) <= (l.type === 'job' ? job : gig) * 86_400_000);
      }
      if (options.after) {
        const { createdAt, id } = options.after;
        result = result.filter((l) => l.createdAt > createdAt || (l.createdAt === createdAt && l.id > id));
      }
    }
    if (options.status) {
      result = result.filter((l) => l.status === options.status);
    }
    if (options.sourceId) {
      result = result.filter((l) => l.sourceId === options.sourceId);
    }
    if (options.type) {
      result = result.filter((l) => (l.type ?? 'gig') === options.type);
    }
    if (typeof options.minBudgetUsd === 'number' && options.minBudgetUsd > 0) {
      const min = options.minBudgetUsd;
      result = result.filter((l) => (l.normalizedUsdMax ?? l.normalizedUsdMin ?? 0) >= min);
    }
    if (options.remote) {
      result = result.filter((l) => isRemoteLead(l));
    }
    if (options.workplaceType) {
      result = result.filter((l) => (l.workplaceType ?? (isRemoteLead(l) ? 'remote' : 'onsite')) === options.workplaceType);
    }
    if (options.skill?.trim()) {
      const skill = options.skill.trim().toLowerCase();
      result = result.filter((l) => (l.skills ?? []).some((s) => s.toLowerCase() === skill));
    }
    if (options.skillsAny?.length) {
      const wanted = new Set(options.skillsAny.map((skill) => skill.toLowerCase()));
      result = result.filter((l) => (l.skills ?? []).some((s) => wanted.has(s.toLowerCase())));
    }
    if (options.language) {
      const russian = options.language === 'ru';
      // `other` is a real tag now: before it existed every non-Russian post counted as English,
      // so an untagged post still does, while a tagged one is read by its own language.
      result = result.filter((l) => (l.lang ? l.lang === options.language : /[А-Яа-яЁё]/.test(titleForLanguage(l.title)) === russian));
    }
    if (options.createdAfter) {
      const since = options.createdAfter;
      result = result.filter((l) => l.createdAt >= since);
    }
    if (options.publishedAfter) {
      const since = Date.parse(options.publishedAfter);
      result = result.filter((l) => Date.parse(l.publishedAt ?? l.createdAt) >= since);
    }
    if (options.directionsAny?.length) {
      const wanted = new Set(options.directionsAny.map((d) => d.toLowerCase()));
      result = result.filter((l) => l.direction && wanted.has(l.direction.toLowerCase()));
    }
    if (options.grade) {
      result = result.filter((l) => l.grade === options.grade);
    }
    if (options.occupationCodes?.length) {
      const codes = options.occupationCodes;
      result = result.filter((l) => matchesOccupationCodes(l, codes));
    }
    if (options.query?.trim()) {
      const q = options.query.trim().toLowerCase();
      const normQ = normalizeTechTokens(q).toLowerCase();
      result = result.filter((l) => {
        const rawText = `${l.title} ${l.text} ${l.author ?? ''} ${l.city ?? ''} ${(l.skills ?? []).join(' ')}`.toLowerCase();
        const normText = normalizeTechTokens(rawText).toLowerCase();
        return rawText.includes(q) || normText.includes(normQ);
      });
    }

    const limit = Math.max(1, Math.min(options.limit ?? 50, 5000));
    const offset = Math.max(0, Math.min(Math.floor(options.offset ?? 0), 10_000));
    // A count needs no ordering and no per-lead copies: the same filters, less work.
    if (countOnly) return result.slice(offset, offset + limit);
    const ascending = feedOnly && Boolean(options.after);
    const usd = (l: Lead): number => l.normalizedUsdMax ?? l.normalizedUsdMin ?? -1;
    const now = Date.now();
    result.sort((a, b) => {
      const order = a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
      if (ascending) return order;
      if (options.sort === 'score') {
        // Same order as Postgres: the directions the site is about first, then the hot rank.
        const priority = feedPriorityRank(a.direction) - feedPriorityRank(b.direction);
        if (priority !== 0) return priority;
        const ranked = (l: Lead) => feedRankScore(l) - ((now - Date.parse(l.createdAt)) / 3_600_000) * SCORE_DECAY_PER_HOUR;
        if (ranked(a) !== ranked(b)) return ranked(b) - ranked(a);
      }
      if (options.sort === 'budget' && usd(a) !== usd(b)) return usd(b) - usd(a);
      return -order;
    });
    return result.slice(offset, offset + limit).map((l) => ({
      ...l,
      votes_up: l.votes_up ?? 0,
      votes_down: l.votes_down ?? 0,
      votes_scam: l.votes_scam ?? 0,
      votes_closed: l.votes_closed ?? 0,
    }));
  }

  async getAdminStats(days = 14): Promise<AdminStats> {
    const week = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const leads = Array.from(this.leads.values());
    const sources = Array.from(this.sources.values());
    return {
      days: lastDays(days).map((day) => {
        const today = leads.filter((l) => l.createdAt.slice(0, 10) === day);
        return {
          day,
          gigs: today.filter((l) => (l.type ?? 'gig') === 'gig' && l.status !== 'rejected').length,
          jobs: today.filter((l) => l.type === 'job' && l.status !== 'rejected').length,
          rejected: today.filter((l) => l.status === 'rejected').length,
        };
      }),
      sources: sources
        .map((s) => {
          const recent = leads.filter((l) => l.sourceId === s.id && l.createdAt > week);
          return {
            sourceId: s.id,
            title: s.title,
            enabled: s.enabled,
            inserted7d: recent.filter((l) => l.status !== 'rejected').length,
            rejected7d: recent.filter((l) => l.status === 'rejected').length,
          };
        })
        .sort((a, b) => b.inserted7d - a.inserted7d || a.title.localeCompare(b.title)),
      users: this.users.size,
      usersNew7d: Array.from(this.users.values()).filter((u) => u.createdAt > week).length,
      votes: this.userVotes.size,
      votes7d: this.userVotes.size,
      participants: this.participants.size,
      observations7d: this.observations.filter((o) => o.receivedAt > week).length,
    };
  }

  async adminUsersOverview(): Promise<AdminUsersData> {
    const nowIso = new Date().toISOString();
    const users = Array.from(this.users.values())
      .sort((a, b) => b.id - a.id)
      .slice(0, 100)
      .map((u) => ({
        id: u.id,
        handle: u.handle,
        role: u.role,
        reputation: null,
        createdAt: u.createdAt,
        banned: false,
        // Lead-level votes and lead-level labels cannot be attributed to a user here.
        votes: 0,
        reviews: Array.from(this.reviews.values()).filter((perUser) => perUser.has(u.id)).length,
        labels: 0,
      }));
    return {
      totals: {
        users: this.users.size,
        new30d: Array.from(this.users.values()).filter((u) => u.createdAt >= new Date(Date.now() - 30 * 86_400_000).toISOString()).length,
        sessions: Array.from(this.sessions.values()).filter((s) => s.expiresAt > nowIso).length,
        reviewers: new Set(Array.from(this.reviews.values()).flatMap((perUser) => [...perUser.keys()])).size,
        voters: 0,
        deliveries7d: 0,
      },
      users,
      subscriptions: [],
    };
  }

  private apiUsage = new Map<string, { dim: ApiUsageDim; calls: number }>();
  private tokenDays = new Set<string>();

  async modelPayStats(days = 14): Promise<ModelPayDay[]> {
    const window = lastDays(days);
    const byDay = new Map<string, ModelPayDay>(window.map((day) => [day, { day, leads: 0, withFacts: 0, withPay: 0 }]));
    for (const lead of this.leads.values()) {
      const cell = byDay.get(lead.createdAt.slice(0, 10));
      if (!cell || lead.status === 'rejected') continue;
      cell.leads++;
      const model = (lead.metadata as Record<string, unknown> | undefined)?.model as { facts?: Record<string, unknown> } | undefined;
      if (model?.facts) {
        cell.withFacts++;
        if (model.facts.payMin != null || model.facts.payMax != null) cell.withPay++;
      }
    }
    return window.map((day) => byDay.get(day)!);
  }

  async bumpApiUsage(dim: ApiUsageDim, calls = 1): Promise<void> {
    const key = [dim.day, dim.surface, dim.detail, dim.tier, dim.client, dim.via].join('\u0000');
    const cell = this.apiUsage.get(key);
    if (cell) cell.calls += calls;
    else this.apiUsage.set(key, { dim, calls });
  }

  async touchTokenDay(userId: number, day = new Date().toISOString().slice(0, 10)): Promise<void> {
    this.tokenDays.add(`${day}\u0000${userId}`);
  }

  async agentUsageStats(days = 14): Promise<AgentUsageStats> {
    const window = lastDays(days);
    const inWindow = Array.from(this.apiUsage.values()).filter((c) => window.includes(c.dim.day));
    const perDay = (day: string, surface: string) =>
      inWindow.filter((c) => c.dim.day === day && c.dim.surface === surface).reduce((a, c) => a + c.calls, 0);
    const top = (pick: (c: { dim: ApiUsageDim; calls: number }) => string) => {
      const by = new Map<string, number>();
      for (const c of inWindow) by.set(pick(c), (by.get(pick(c)) ?? 0) + c.calls);
      return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
    };
    return {
      days: window.map((day) => ({
        day,
        api: perDay(day, 'api'),
        mcp: perDay(day, 'mcp'),
        research: perDay(day, 'research'),
      })),
      details: top((c) => `${c.dim.surface}:${c.dim.detail}`).map(([k, calls]) => {
        const sep = k.indexOf(':');
        return { surface: k.slice(0, sep), detail: k.slice(sep + 1), calls };
      }),
      tokens: window.map((day) => ({
        day,
        active: Array.from(this.tokenDays).filter((t) => t.startsWith(`${day}\u0000`)).length,
      })),
      via: top((c) => c.dim.via).map(([via, calls]) => ({ via: via || 'direct', calls })),
      clients: top((c) => c.dim.client).map(([client, calls]) => ({ client, calls })),
    };
  }

  async getStats(): Promise<Stats> {
    const all = Array.from(this.leads.values());
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    return {
      sources: this.sources.size,
      enabledSources: Array.from(this.sources.values()).filter((s) => s.enabled).length,
      leads: all.length,
      newLeads: all.filter((l) => l.status === 'new').length,
      deliveredLeads: all.filter((l) => l.status === 'delivered').length,
      rejectedLeads: all.filter((l) => l.status === 'rejected').length,
      last24h: all.filter((l) => l.createdAt >= since).length,
    };
  }

  async getSourceHealth(): Promise<SourceHealth[]> {
    const sources = await this.listSources();
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

    return sources.map((source) => {
      const sourceRuns = this.runs.filter((r) => r.sourceId === source.id);
      const recentRuns = sourceRuns.filter((r) => r.startedAt >= since);
      const errors = recentRuns.filter((r) => Boolean(r.error)).length;
      const lastRun = sourceRuns[0];

      return {
        source,
        lastRun,
        last24h: {
          found: recentRuns.reduce((acc, r) => acc + r.found, 0),
          inserted: recentRuns.reduce((acc, r) => acc + r.inserted, 0),
          duplicates: recentRuns.reduce((acc, r) => acc + r.duplicates, 0),
          rejected: recentRuns.reduce((acc, r) => acc + r.rejected, 0),
          delivered: recentRuns.reduce((acc, r) => acc + r.delivered, 0),
          errors,
          runs: recentRuns.length,
        },
        successRate: recentRuns.length > 0 ? Math.round(((recentRuns.length - errors) / recentRuns.length) * 100) : 0,
        failedInRow: countFailedInRow(sourceRuns),
      };
    });
  }

  async salaryMedians(createdAfter: string, _floorUsd: number, _minSample: number): Promise<Map<string, number>> {
    // computeSalaryMedians applies the same floor and sample size.
    const recent = [...this.leads.values()].filter((lead) => lead.status !== 'rejected' && (lead.state ?? 'active') === 'active' && lead.createdAt >= createdAfter);
    return new Map(computeSalaryMedians(recent));
  }

  async recordRun(run: RunRecord): Promise<void> {
    this.runs.unshift(run);
  }

  async listRuns(limit = 20, sourceId?: string): Promise<RunRecord[]> {
    let filtered = this.runs;
    if (sourceId) {
      filtered = filtered.filter((r) => r.sourceId === sourceId);
    }
    return filtered.slice(0, limit);
  }

  async recordDelivery(leadId: string, sink: string, status: 'sent' | 'failed', error?: string): Promise<void> {
    this.deliveries.unshift({
      id: randomUUID(),
      leadId,
      sink,
      status,
      error,
      createdAt: new Date().toISOString(),
    });
  }

  async initLeadDeliveries(leadId: string, sinks: string[]): Promise<void> {
    const now = new Date().toISOString();
    for (const sink of sinks) {
      const key = `${leadId}:${sink}`;
      if (!this.leadDeliveries.has(key)) {
        this.leadDeliveries.set(key, {
          leadId,
          sink,
          status: 'pending',
          attempts: 0,
          nextAttemptAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }
    }
  }

  async updateLeadDelivery(
    leadId: string,
    sink: string,
    status: 'sent' | 'failed',
    error?: string,
    nextAttemptAt?: string
  ): Promise<void> {
    const key = `${leadId}:${sink}`;
    const current = this.leadDeliveries.get(key);
    const now = new Date().toISOString();
    if (current) {
      current.status = status;
      current.attempts += 1;
      current.lastError = error;
      current.nextAttemptAt = nextAttemptAt ?? now;
      current.leasedUntil = undefined;
      current.updatedAt = now;
    } else {
      this.leadDeliveries.set(key, {
        leadId,
        sink,
        status,
        attempts: 1,
        nextAttemptAt: nextAttemptAt ?? now,
        lastError: error,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  async getPendingDeliveries(limit = 50): Promise<LeadDeliveryRecord[]> {
    const now = new Date().toISOString();
    const pending = Array.from(this.leadDeliveries.values())
      .filter((d) => d.status !== 'sent' && d.attempts < 5 && d.nextAttemptAt <= now && (!d.leasedUntil || d.leasedUntil <= now))
      .sort((a, b) => a.nextAttemptAt.localeCompare(b.nextAttemptAt));
    return pending.slice(0, limit).map((d) => ({ ...d }));
  }

  async claimPendingDeliveries(limit: number, leaseMs: number): Promise<LeadDeliveryRecord[]> {
    const now = new Date().toISOString();
    const leaseEnd = new Date(Date.now() + leaseMs).toISOString();
    const due = Array.from(this.leadDeliveries.values())
      .filter((d) => d.status !== 'sent' && d.attempts < 5 && d.nextAttemptAt <= now && (!d.leasedUntil || d.leasedUntil <= now))
      .sort((a, b) => a.nextAttemptAt.localeCompare(b.nextAttemptAt))
      .slice(0, limit);
    for (const d of due) d.leasedUntil = leaseEnd;
    return due.map((d) => ({ ...d }));
  }

  async claimLeadDeliveries(leadId: string, leaseMs: number): Promise<LeadDeliveryRecord[]> {
    const now = new Date().toISOString();
    const leaseEnd = new Date(Date.now() + leaseMs).toISOString();
    const due = Array.from(this.leadDeliveries.values())
      .filter((d) => d.leadId === leadId && d.status !== 'sent' && (!d.leasedUntil || d.leasedUntil <= now));
    for (const d of due) d.leasedUntil = leaseEnd;
    return due.map((d) => ({ ...d }));
  }

  async getLeadDeliveries(leadId: string): Promise<LeadDeliveryRecord[]> {
    return Array.from(this.leadDeliveries.values())
      .filter((d) => d.leadId === leadId)
      .sort((a, b) => a.sink.localeCompare(b.sink));
  }

  async createSession(sessionId: string, expiresAt: string, userId?: number): Promise<void> {
    this.sessions.set(sessionId, { id: sessionId, expiresAt, userId });
  }

  /** Admin sessions (token login) have no user; GitHub sessions carry one. */
  async validateSession(sessionId: string): Promise<boolean> {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    return s.userId === undefined && s.expiresAt > new Date().toISOString();
  }

  async deleteSession(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId);
  }

  async purgeExpiredSessions(): Promise<number> {
    const now = new Date().toISOString();
    let removed = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (session.expiresAt <= now) {
        this.sessions.delete(id);
        removed++;
      }
    }
    return removed;
  }

  async upsertGitHubUser(input: UpsertGitHubUserInput): Promise<UserRecord> {
    const existingId = this.usersByGithubId.get(input.githubId);
    if (existingId !== undefined) {
      const existing = this.users.get(existingId)!;
      const updated: UserRecord = { ...existing, handle: input.handle, githubCreatedAt: input.githubCreatedAt ?? existing.githubCreatedAt };
      this.users.set(existingId, updated);
      return updated;
    }
    const user: UserRecord = {
      id: this.nextUserId++,
      githubId: input.githubId,
      handle: input.handle,
      role: 'participant',
      createdAt: new Date().toISOString(),
      githubCreatedAt: input.githubCreatedAt,
    };
    this.users.set(user.id, user);
    this.usersByGithubId.set(input.githubId, user.id);
    return user;
  }

  private extensionTokens = new Map<string, number>();

  async saveExtensionToken(tokenHash: string, userId: number): Promise<void> {
    this.extensionTokens.set(tokenHash, userId);
  }

  async getUserByExtensionToken(tokenHash: string): Promise<UserRecord | null> {
    const userId = this.extensionTokens.get(tokenHash);
    return userId === undefined ? null : this.users.get(userId) ?? null;
  }

  async deleteExtensionToken(tokenHash: string): Promise<void> {
    this.extensionTokens.delete(tokenHash);
  }

  private telegramAccounts = new Map<string, UserTelegramAccountRecord>();
  private userSourcesMap = new Map<string, UserSourceRecord>();

  async upsertTelegramAccount(input: UserTelegramAccountInput): Promise<UserTelegramAccountRecord> {
    const existing = [...this.telegramAccounts.values()].find(
      (a) => a.userId === input.userId && a.tgUserId === input.tgUserId,
    );
    const now = new Date().toISOString();
    const record: UserTelegramAccountRecord = {
      id: existing ? existing.id : randomUUID(),
      userId: input.userId,
      tgUserId: input.tgUserId,
      tgUsername: input.tgUsername ?? null,
      displayName: input.displayName ?? null,
      phone: input.phone ?? null,
      sessionEncrypted: input.sessionEncrypted,
      iv: input.iv,
      tag: input.tag,
      status: input.status ?? 'active',
      lastPolledAt: existing?.lastPolledAt ?? null,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    this.telegramAccounts.set(record.id, record);
    return record;
  }

  async listTelegramAccounts(userId: number): Promise<UserTelegramAccountRecord[]> {
    return [...this.telegramAccounts.values()]
      .filter((a) => a.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getTelegramAccount(id: string, userId?: number): Promise<UserTelegramAccountRecord | null> {
    const account = this.telegramAccounts.get(id);
    if (!account) return null;
    if (userId !== undefined && account.userId !== userId) return null;
    return account;
  }

  async deleteTelegramAccount(id: string, userId: number): Promise<boolean> {
    const account = this.telegramAccounts.get(id);
    if (!account || account.userId !== userId) return false;
    // ON DELETE CASCADE in Postgres.
    for (const [sourceId, source] of this.userSourcesMap) if (source.accountId === id) this.userSourcesMap.delete(sourceId);
    return this.telegramAccounts.delete(id);
  }

  async setTelegramAccountStatus(id: string, status: UserTelegramAccountRecord['status']): Promise<void> {
    const account = this.telegramAccounts.get(id);
    if (account) this.telegramAccounts.set(id, { ...account, status, updatedAt: new Date().toISOString() });
  }

  async listDueUserSources(beforeIso: string, limit: number): Promise<UserSourceRecord[]> {
    return [...this.userSourcesMap.values()]
      .filter((s) => s.enabled && this.telegramAccounts.get(s.accountId)?.status === 'active')
      .filter((s) => !s.lastPolledAt || s.lastPolledAt < beforeIso)
      .sort((a, b) => (a.lastPolledAt ?? '').localeCompare(b.lastPolledAt ?? ''))
      .slice(0, limit);
  }

  async createUserSource(input: UserSourceInput): Promise<UserSourceRecord> {
    const now = new Date().toISOString();
    const record: UserSourceRecord = {
      id: randomUUID(),
      userId: input.userId,
      accountId: input.accountId,
      title: input.title,
      folder: input.folder ?? null,
      chats: input.chats ?? [],
      cursors: input.cursors ?? {},
      shareToNetwork: input.shareToNetwork !== false,
      enabled: input.enabled !== false,
      lastPolledAt: null,
      lastError: null,
      lastCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.userSourcesMap.set(record.id, record);
    return record;
  }

  async listUserSources(userId: number): Promise<UserSourceRecord[]> {
    return [...this.userSourcesMap.values()]
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getUserSource(id: string, userId?: number): Promise<UserSourceRecord | null> {
    const source = this.userSourcesMap.get(id);
    if (!source) return null;
    if (userId !== undefined && source.userId !== userId) return null;
    return source;
  }

  async updateUserSource(
    id: string,
    userId: number,
    patch: Partial<Omit<UserSourceRecord, 'id' | 'userId' | 'accountId' | 'createdAt'>>,
  ): Promise<UserSourceRecord | null> {
    const source = this.userSourcesMap.get(id);
    if (!source || source.userId !== userId) return null;
    const updated: UserSourceRecord = {
      ...source,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.userSourcesMap.set(id, updated);
    return updated;
  }

  async deleteUserSource(id: string, userId: number): Promise<boolean> {
    const source = this.userSourcesMap.get(id);
    if (!source || source.userId !== userId) return false;
    return this.userSourcesMap.delete(id);
  }

  async getUserBySession(sessionId: string): Promise<UserRecord | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.userId === undefined) return null;
    if (session.expiresAt <= new Date().toISOString()) return null;
    return this.users.get(session.userId) ?? null;
  }

  async getUserVote(leadId: string, userId: number): Promise<LeadVoteSignal | null> {
    return this.userVotes.get(`${userId}:${leadId}`) ?? null;
  }

  async recordUserVote(
    leadId: string,
    userId: number,
    signal: LeadVoteSignal,
  ): Promise<UserVoteResult> {
    const lead = this.leads.get(leadId);
    if (!lead) {
      throw new Error(`Lead not found: ${leadId}`);
    }

    const voteKey = `${userId}:${leadId}`;
    const previousVote = this.userVotes.get(voteKey);

    const decrementSignal = (sig: LeadVoteSignal) => {
      if (sig === 'useful') lead.votes_up = Math.max(0, (lead.votes_up ?? 0) - 1);
      else if (sig === 'junk') lead.votes_down = Math.max(0, (lead.votes_down ?? 0) - 1);
      else if (sig === 'scam') lead.votes_scam = Math.max(0, (lead.votes_scam ?? 0) - 1);
      else if (sig === 'closed') lead.votes_closed = Math.max(0, (lead.votes_closed ?? 0) - 1);
    };

    const incrementSignal = (sig: LeadVoteSignal) => {
      if (sig === 'useful') lead.votes_up = (lead.votes_up ?? 0) + 1;
      else if (sig === 'junk') lead.votes_down = (lead.votes_down ?? 0) + 1;
      else if (sig === 'scam') lead.votes_scam = (lead.votes_scam ?? 0) + 1;
      else if (sig === 'closed') lead.votes_closed = (lead.votes_closed ?? 0) + 1;
    };

    let activeVote: LeadVoteSignal | null = signal;

    if (previousVote === signal) {
      // Toggle off / cancel vote
      decrementSignal(signal);
      this.userVotes.delete(voteKey);
      activeVote = null;
    } else {
      if (previousVote) {
        decrementSignal(previousVote);
      }
      incrementSignal(signal);
      this.userVotes.set(voteKey, signal);
    }

    const baseScore = (lead as any).baseScore ?? lead.score;
    const { score: newScore, status: newStatus } = recalculateVoteScoreAndStatus(
      lead.status,
      baseScore,
      {
        useful: lead.votes_up ?? 0,
        junk: lead.votes_down ?? 0,
        scam: lead.votes_scam ?? 0,
        closed: lead.votes_closed ?? 0,
      },
    );
    lead.score = newScore;
    lead.status = newStatus;

    return {
      votes_up: lead.votes_up ?? 0,
      votes_down: lead.votes_down ?? 0,
      votes_scam: lead.votes_scam ?? 0,
      votes_closed: lead.votes_closed ?? 0,
      score: newScore,
      status: newStatus,
      alreadyVoted: false,
      myVote: activeVote,
    };
  }

  async deleteLead(id: string): Promise<boolean> {
    const lead = this.leads.get(id);
    if (lead) {
      this.leadsByFingerprint.delete(lead.fingerprint);
      if (lead.externalId) {
        this.leadsByExternal.delete(`${lead.sourceId}:${lead.externalId}`);
      }
    }
    return this.leads.delete(id);
  }

  async cleanupOldLeads(retentionDays: number, archiveDir?: string): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();
    let removed = 0;
    for (const [id, lead] of this.leads.entries()) {
      if (lead.createdAt < cutoff && (archiveDir === undefined || this.isExported(lead, archiveDir))) {
        this.leadsByFingerprint.delete(lead.fingerprint);
        if (lead.externalId) {
          this.leadsByExternal.delete(`${lead.sourceId}:${lead.externalId}`);
        }
        this.leads.delete(id);
        removed++;
      }
    }
    return removed;
  }

  async cleanupRuns(retentionDays: number): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();
    const before = this.runs.length;
    this.runs = this.runs.filter((run) => run.startedAt >= cutoff);
    return before - this.runs.length;
  }

  async cleanupLeadDeliveries(retentionDays: number): Promise<number> {
    const cutoff = Date.now() - retentionDays * 24 * 3600 * 1000;
    let count = 0;
    for (const [key, record] of this.leadDeliveries.entries()) {
      if (record.status === 'sent' && new Date(record.updatedAt).getTime() < cutoff) {
        this.leadDeliveries.delete(key);
        count++;
      }
    }
    return count;
  }

  async vacuumLeads(): Promise<void> {}

  /** Warm step: hide leads older than hotDays from the feed/API; the full row stays. */
  async archiveOldLeads(hotDays: number): Promise<number> {
    const cutoff = Date.now() - hotDays * 24 * 3600 * 1000;
    let archived = 0;
    for (const lead of this.leads.values()) {
      if (!lead.archivedAt && Date.parse(lead.createdAt) < cutoff) {
        lead.archivedAt = new Date().toISOString();
        archived++;
      }
    }
    return archived;
  }

  /** Cold export: fully-archived UTC months as gzipped JSONL, one file per month. */
  async exportArchivedLeads(dir: string, hotDays: number): Promise<string[]> {
    mkdirSync(dir, { recursive: true });
    const byMonth = new Map<string, Lead[]>();
    const hotEnd = Date.now() - (hotDays + 1) * 24 * 3600 * 1000;
    for (const lead of this.leads.values()) {
      if (!lead.archivedAt) continue;
      const month = utcMonthOf(lead.createdAt);
      if (!utcMonthEndsBy(month, hotEnd)) continue;
      const rows = byMonth.get(month);
      if (rows) rows.push(lead);
      else byMonth.set(month, [lead]);
    }
    const written: string[] = [];
    for (const [month, rows] of [...byMonth].sort(([a], [b]) => a.localeCompare(b))) {
      if (archivedMonthWrittenAt(dir, month)) continue;
      const file = archiveFileOf(dir, month);
      rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      await writeJsonlGzAtomic(file, (async function* () { yield* rows; })());
      written.push(file);
    }
    return written;
  }

  /** Cold step: shrink exported leads older than retentionDays in place (see Store.compactOldLeads). */
  async compactOldLeads(retentionDays: number, archiveDir: string): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 3600 * 1000).toISOString();
    let compacted = 0;
    for (const lead of this.leads.values()) {
      if (lead.compactedAt || lead.createdAt >= cutoff || !this.isExported(lead, archiveDir)) continue;
      lead.text = researchTextHead(lead.text, this.sources.get(lead.sourceId)?.kind);
      lead.contacts = [];
      if (lead.metadata) {
        const metadata = { ...lead.metadata };
        for (const key of COMPACT_DROP_METADATA_KEYS) delete metadata[key];
        lead.metadata = metadata;
      }
      lead.compactedAt = new Date().toISOString();
      compacted++;
    }
    return compacted;
  }

  /** The lead's full copy is on disk: archived, and archived before its month file was written. */
  private isExported(lead: Lead, archiveDir: string): boolean {
    if (!lead.archivedAt) return false;
    const writtenAt = archivedMonthWrittenAt(archiveDir, utcMonthOf(lead.createdAt));
    return writtenAt !== undefined && Date.parse(lead.archivedAt) <= writtenAt.getTime() + EXPORT_CLOCK_SLACK_MS;
  }

  async getLeadsForFeed(options: FeedOptions = {}): Promise<Lead[]> {
    return this.queryLeads(options, true);
  }

  async countLeads(options: FeedOptions & { feedOnly?: boolean } = {}): Promise<number> {
    return this.queryLeads(options, options.feedOnly === true, true).length;
  }

  // --- radar/2 hub ---
  private participants = new Map<string, ParticipantRecord>();
  private events = new Map<string, StoredEvent>();
  private observations: ObservationRecord[] = [];
  private signals = new Map<string, SignalRecord>();
  private authReplay = new Map<string, string>();

  async touchParticipant(pubkey: string): Promise<ParticipantRecord> {
    const now = new Date().toISOString();
    const existing = this.participants.get(pubkey);
    if (existing) {
      existing.lastSeenAt = now;
      return { ...existing };
    }
    const created: ParticipantRecord = { pubkey, profile: {}, createdAt: now, lastSeenAt: now, rating: 0 };
    this.participants.set(pubkey, created);
    return { ...created };
  }

  async getParticipant(pubkey: string): Promise<ParticipantRecord | null> {
    const p = this.participants.get(pubkey);
    return p ? { ...p } : null;
  }

  async setParticipantProfile(pubkey: string, profile: Record<string, unknown>): Promise<void> {
    await this.touchParticipant(pubkey);
    this.participants.get(pubkey)!.profile = profile;
  }

  async insertEvent(event: StoredEvent): Promise<boolean> {
    if (this.events.has(event.id)) return false;
    this.events.set(event.id, { ...event });
    return true;
  }

  async addObservation(record: ObservationRecord): Promise<void> {
    if (this.observations.some((o) => o.eventId === record.eventId)) return;
    this.observations.push({ ...record });
  }

  async listObservations(leadId: string): Promise<ObservationRecord[]> {
    return this.observations
      .filter((o) => o.leadId === leadId && this.leads.has(o.leadId))
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
      .map((o) => ({ ...o }));
  }

  async listObservationsByPubkey(pubkey: string, limit: number): Promise<ObservationRecord[]> {
    return this.observations
      .filter((o) => o.pubkey === pubkey && this.leads.has(o.leadId))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, limit)
      .map((o) => ({ ...o }));
  }

  async countObservationsByPubkey(pubkey: string): Promise<number> {
    return this.observations.filter((o) => o.pubkey === pubkey && this.leads.has(o.leadId)).length;
  }

  async findObservationsByPost(platform: string, channel: string, messageId: string): Promise<ObservationRecord[]> {
    return this.observations
      .filter((o) => o.platform === platform && o.channel === channel && o.messageId === messageId && this.leads.has(o.leadId))
      .map((o) => ({ ...o }));
  }

  async upsertSignal(record: SignalRecord): Promise<void> {
    this.signals.set(`${record.leadId}\u0000${record.pubkey}`, { ...record });
  }

  async deleteSignal(leadId: string, pubkey: string): Promise<void> {
    this.signals.delete(`${leadId}\u0000${pubkey}`);
  }

  async listSignals(leadId: string): Promise<SignalRecord[]> {
    return [...this.signals.values()].filter((s) => s.leadId === leadId && this.leads.has(s.leadId)).map((s) => ({ ...s }));
  }

  async rememberAuth(id: string, expiresAt: string): Promise<boolean> {
    const now = new Date().toISOString();
    for (const [key, exp] of this.authReplay) if (exp < now) this.authReplay.delete(key);
    if (this.authReplay.has(id)) return false;
    this.authReplay.set(id, expiresAt);
    return true;
  }

  // --- rating and moderation ---
  private ledger: LedgerEntry[] = [];
  private decisions = new Map<string, LeadDecision>();
  private contactFlags = new Map<string, ContactFlag>();

  async getUserByHandle(handle: string): Promise<UserRecord | null> {
    const user = [...this.users.values()].find((item) => item.handle.toLowerCase() === handle.toLowerCase());
    return user ? { ...user } : null;
  }

  async listUsers(limit: number): Promise<UserRecord[]> {
    return [...this.users.values()].slice(0, limit).map((user) => ({ ...user }));
  }

  async setUserPublic(id: number, value: boolean): Promise<void> {
    const user = this.users.get(id);
    if (user) user.publicProfile = value;
  }

  async getUserById(id: number): Promise<UserRecord | null> {
    const user = this.users.get(id);
    return user ? { ...user } : null;
  }

  async linkParticipantGithub(pubkey: string, userId: number): Promise<void> {
    await this.touchParticipant(pubkey);
    for (const p of this.participants.values()) if (p.githubUserId === userId) p.githubUserId = undefined;
    this.participants.get(pubkey)!.githubUserId = userId;
  }

  async getParticipantByGithubUser(userId: number): Promise<ParticipantRecord | null> {
    for (const p of this.participants.values()) if (p.githubUserId === userId) return { ...p };
    return null;
  }

  async banParticipant(pubkey: string, reason: string | null): Promise<void> {
    await this.touchParticipant(pubkey);
    const p = this.participants.get(pubkey)!;
    p.bannedAt = reason === null ? undefined : new Date().toISOString();
    p.bannedReason = reason ?? undefined;
  }

  async setParticipantRatings(ratings: Map<string, number>): Promise<void> {
    for (const p of this.participants.values()) p.rating = ratings.get(p.pubkey) ?? 0;
  }

  async listObservationsSince(sinceIso: string): Promise<ObservationRecord[]> {
    return this.observations
      .filter((o) => o.receivedAt >= sinceIso && this.leads.has(o.leadId))
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
      .map((o) => ({ ...o }));
  }

  async replaceLedger(leadIds: string[], entries: LedgerEntry[]): Promise<void> {
    const ids = new Set(leadIds);
    this.ledger = [...this.ledger.filter((e) => !ids.has(e.leadId)), ...entries.map((e) => ({ ...e }))];
  }

  async sumLedger(sinceIso: string): Promise<Map<string, number>> {
    const sums = new Map<string, number>();
    for (const e of this.ledger) {
      if (e.createdAt < sinceIso || !this.leads.has(e.leadId)) continue;
      sums.set(e.pubkey, (sums.get(e.pubkey) ?? 0) + e.points);
    }
    return sums;
  }

  async listLedger(pubkey: string, sinceIso: string, limit: number): Promise<LedgerEntry[]> {
    return this.ledger
      .filter((e) => e.pubkey === pubkey && e.createdAt >= sinceIso && this.leads.has(e.leadId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((e) => ({ ...e }));
  }

  async getLeadDecision(leadId: string): Promise<LeadDecision | null> {
    const d = this.decisions.get(leadId);
    return d && this.leads.has(leadId) ? { ...d } : null;
  }

  async setLeadDecision(leadId: string, decision: Omit<LeadDecision, 'leadId' | 'decidedAt'> | null): Promise<void> {
    if (decision === null) this.decisions.delete(leadId);
    else this.decisions.set(leadId, { ...decision, leadId, decidedAt: new Date().toISOString() });
  }

  async setContactFlag(contact: Contact, flag: Omit<ContactFlag, 'type' | 'value' | 'createdAt'> | null): Promise<void> {
    const key = contactKey(contact);
    if (flag === null) this.contactFlags.delete(key);
    else this.contactFlags.set(key, { ...flag, type: contact.type, value: contact.value, createdAt: new Date().toISOString() });
  }

  async getContactFlags(contacts: Contact[]): Promise<ContactFlag[]> {
    return contacts.map((c) => this.contactFlags.get(contactKey(c))).filter((f): f is ContactFlag => Boolean(f)).map((f) => ({ ...f }));
  }

  private subscriptions = new Map<string, SubscriptionRecord>();
  private telegramLinks = new Map<number, { chatId?: string; code?: string; codeExpiresAt?: string; linkedAt?: string }>();
  private ledgerNotices = new Map<number, Set<string>>();

  async createSubscription(subscription: SubscriptionRecord): Promise<void> {
    this.subscriptions.set(subscription.id, { ...subscription });
  }

  async listSubscriptions(userId: number): Promise<SubscriptionRecord[]> {
    return [...this.subscriptions.values()].filter((s) => s.userId === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map((s) => ({ ...s }));
  }

  async getSubscription(id: string): Promise<SubscriptionRecord | null> {
    const found = this.subscriptions.get(id);
    return found ? { ...found } : null;
  }

  async updateSubscription(id: string, patch: Partial<Omit<SubscriptionRecord, 'id' | 'userId' | 'createdAt'>>): Promise<void> {
    const found = this.subscriptions.get(id);
    if (found) this.subscriptions.set(id, { ...found, ...patch });
  }

  async deleteSubscription(id: string, userId: number): Promise<boolean> {
    const found = this.subscriptions.get(id);
    if (!found || found.userId !== userId) return false;
    return this.subscriptions.delete(id);
  }

  async listActiveSubscriptions(limit: number): Promise<SubscriptionRecord[]> {
    return [...this.subscriptions.values()].filter((s) => !s.paused).slice(0, limit).map((s) => ({ ...s, filters: { ...s.filters } }));
  }

  async listDueSubscriptions(checkedBefore: string, limit: number): Promise<SubscriptionRecord[]> {
    return [...this.subscriptions.values()]
      .filter((s) => !s.paused && (!s.checkedAt || s.checkedAt < checkedBefore))
      .sort((a, b) => (a.checkedAt ?? '').localeCompare(b.checkedAt ?? ''))
      .slice(0, limit)
      .map((s) => ({ ...s }));
  }

  async setTelegramLinkCode(userId: number, code: string, expiresAt: string): Promise<void> {
    this.telegramLinks.set(userId, { ...this.telegramLinks.get(userId), code, codeExpiresAt: expiresAt });
  }

  async linkTelegramChat(code: string, chatId: string, now: string): Promise<number | null> {
    for (const [userId, link] of this.telegramLinks) {
      if (link.code === code && link.codeExpiresAt && link.codeExpiresAt > now) {
        this.telegramLinks.set(userId, { chatId, linkedAt: now });
        return userId;
      }
    }
    return null;
  }

  async getTelegramChat(userId: number): Promise<string | null> {
    return this.telegramLinks.get(userId)?.chatId ?? null;
  }

  async listTelegramLinks(): Promise<Array<{ userId: number; chatId: string; linkedAt: string }>> {
    return [...this.telegramLinks].filter(([, link]) => link.chatId).map(([userId, link]) => ({ userId, chatId: link.chatId!, linkedAt: link.linkedAt ?? new Date(0).toISOString() }));
  }

  async listLedgerNotices(userId: number): Promise<Set<string>> {
    return new Set(this.ledgerNotices.get(userId));
  }

  async addLedgerNotices(userId: number, entries: Array<{ leadId: string; kind: string }>): Promise<void> {
    const seen = this.ledgerNotices.get(userId) ?? new Set<string>();
    for (const entry of entries) seen.add(`${entry.leadId}:${entry.kind}`);
    this.ledgerNotices.set(userId, seen);
  }

  private agentTokens = new Map<number, string>();

  async setAgentToken(userId: number, tokenHash: string): Promise<void> {
    this.agentTokens.set(userId, tokenHash);
  }

  async getUserByAgentToken(tokenHash: string): Promise<UserRecord | null> {
    for (const [userId, hash] of this.agentTokens) {
      if (hash === tokenHash) return this.users.get(userId) ?? null;
    }
    return null;
  }

  async hasAgentToken(userId: number): Promise<boolean> {
    return this.agentTokens.has(userId);
  }

  async deleteAgentToken(userId: number): Promise<void> {
    this.agentTokens.delete(userId);
  }

  async unlinkTelegramChat(chatId: string): Promise<number | null> {
    for (const [userId, link] of this.telegramLinks) {
      if (link.chatId === chatId) {
        this.telegramLinks.set(userId, { ...link, chatId: undefined });
        return userId;
      }
    }
    return null;
  }

  async close(): Promise<void> {
    this.subscriptions.clear();
    this.telegramLinks.clear();
    this.ledgerNotices.clear();
    this.sources.clear();
    this.leads.clear();
    this.leadsByFingerprint.clear();
    this.leadsByExternal.clear();
    this.runs = [];
    this.deliveries = [];
    this.leadDeliveries.clear();
    this.users.clear();
    this.usersByGithubId.clear();
    this.userVotes.clear();
    this.sessions.clear();
  }
}
