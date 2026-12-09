import { describe, expect, it } from 'vitest';
import { handleMcpRequest, MCP_TOOLS, sinceInstant, type McpBackend } from '../src/mcp/server.ts';
import { ConfirmationLadder } from '../src/mcp/safety.ts';
import type { ListLeadsOptions } from '../src/core/store.ts';
import type { Lead } from '../src/core/types.ts';

function lead(overrides: Partial<Lead>): Lead {
  return {
    id: 'lead',
    sourceId: 'src',
    type: 'job',
    title: 'Title',
    text: 'Text',
    fingerprint: `fp-${overrides.id ?? 'lead'}`,
    titleKey: 'title',
    status: 'new',
    score: 50,
    reasons: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

const LEADS: Lead[] = [
  lead({
    id: 'lead-go',
    type: 'job',
    title: 'Senior Golang Engineer',
    text: 'Microservices with Go, Kafka, PostgreSQL',
    budget: 450000,
    currency: 'RUB',
    skills: ['Golang', 'Kafka', 'PostgreSQL'],
    contacts: [{ type: 'telegram', value: '@hr_go' }],
  }),
  lead({
    id: 'lead-landing',
    type: 'gig',
    title: 'Landing Page in Next.js',
    text: 'Fast landing page with animations',
    budget: 50000,
    currency: 'RUB',
    skills: ['React', 'Next.js'],
  }),
];

const backend: McpBackend = {
  async listLeads(options) {
    return LEADS.filter((l) => !options.type || l.type === options.type)
      .filter((l) => !options.query || `${l.title} ${l.text}`.toLowerCase().includes(options.query.toLowerCase()));
  },
  async getLead(id) {
    return LEADS.find((l) => l.id === id) ?? null;
  },
};

type Content = { result?: { content?: Array<{ text: string }>; [key: string]: unknown }; error?: { code: number } };

async function call(name: string, args: Record<string, unknown> = {}): Promise<Content> {
  return (await handleMcpRequest(
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } },
    backend,
  )) as Content;
}

function parsed(resp: Content): any {
  return JSON.parse(resp.result?.content?.[0]?.text ?? 'null');
}

describe('MCP server', () => {
  it('answers initialize with a supported protocol version and tools capability', async () => {
    const resp = (await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
      backend,
    )) as Content;
    expect(resp.result?.protocolVersion).toBe('2024-11-05');
    expect(resp.result?.capabilities).toEqual({ tools: {} });
  });

  it('does not answer notifications', async () => {
    expect(await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, backend)).toBeNull();
  });

  it('lists the tools', async () => {
    const resp = (await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, backend)) as Content;
    expect((resp.result!.tools as unknown[]).length).toBe(MCP_TOOLS.length);
    expect(MCP_TOOLS.map((t) => t.name)).toEqual([
      'search_leads',
      'get_lead_details',
      'estimate_compensation',
      'submit_lead',
      'vote_lead',
      'get_market_analytics',
      'save_search',
      'list_saved_searches',
      'xray_generate_dorks',
      'get_research_report',
      'get_research_index',
    ]);
  });

  it('advertises MCP tool annotations so clients know which tools need confirmation', async () => {
    const resp = (await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, backend)) as Content;
    const tools = resp.result!.tools as Array<{ name: string; annotations?: Record<string, boolean> }>;
    const writeTools = new Set(['submit_lead', 'vote_lead', 'save_search']);
    for (const tool of tools) {
      expect(tool.annotations, `${tool.name} has no annotations`).toBeDefined();
      expect(tool.annotations!.readOnlyHint).toBe(!writeTools.has(tool.name));
      expect(tool.annotations!.destructiveHint).toBe(false);
      expect(tool.annotations!.openWorldHint).toBe(true);
    }
    // A client must be able to tell a mutating tool from a read-only one.
    expect(tools.find((t) => t.name === 'submit_lead')!.annotations!.readOnlyHint).toBe(false);
    expect(tools.find((t) => t.name === 'search_leads')!.annotations!.readOnlyHint).toBe(true);
  });

  it('searches by query, skills and minimum budget', async () => {
    const ids = async (args: Record<string, unknown>) => parsed(await call('search_leads', args)).results.map((l: Lead) => l.id);
    expect(await ids({ query: 'golang' })).toEqual(['lead-go']);
    expect(await ids({ skills: ['react', 'vue'] })).toEqual(['lead-landing']);
    expect(await ids({ min_budget: 100000 })).toEqual(['lead-go']);
  });

  it('hands the filters to the database and pages with next_offset', async () => {
    const seen: ListLeadsOptions[] = [];
    const many = Array.from({ length: 12 }, (_, i) => lead({ id: `l${i}`, title: `Разработчик ${i}`, isRemote: true }));
    const paging: McpBackend = {
      async listLeads(options) {
        seen.push(options);
        return many.slice(options.offset ?? 0, (options.offset ?? 0) + (options.limit ?? 50));
      },
      async getLead() {
        return null;
      },
    };
    const first = JSON.parse((await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_leads', arguments: { market: 'ru', remote: true, skills: ['Python'], min_budget_rub: 100000, since: '24h' } } },
      paging,
    ) as Content).result!.content![0]!.text);
    expect(first.results).toHaveLength(10);
    expect(first.results[0]).toMatchObject({ id: 'l0', market: 'ru', where: 'remote' });
    expect(first.next_offset).toBe(10);
    expect(seen[0]).toMatchObject({ language: 'ru', remote: true, skill: 'Python', limit: 11, offset: 0 });
    expect(seen[0]!.minBudgetUsd).toBeGreaterThan(0);
    // `since` narrows by the publication date now; the collection window stays for sort-only calls.
    expect(Date.now() - Date.parse(seen[0]!.publishedAfter!)).toBeLessThan(24 * 3_600_000 + 60_000);
    expect(seen[0]!.createdAfter).toBeUndefined();
    expect(sinceInstant('7d', new Date('2026-10-29T00:00:00Z'))).toBe('2026-10-22T00:00:00.000Z');
    expect(sinceInstant('nonsense')).toBeUndefined();
  });

  it('passes workplace and direction filters and returns them in compact lead', async () => {
    const seen: ListLeadsOptions[] = [];
    const leads = [lead({ id: 'l1', title: 'Backend Dev', workplaceType: 'hybrid', direction: 'backend' })];
    const mockBackend: McpBackend = {
      async listLeads(options) {
        seen.push(options);
        return leads;
      },
      async getLead() { return null; },
    };
    const res = JSON.parse((await handleMcpRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'search_leads', arguments: { workplace: 'hybrid', direction: 'backend' } } },
      mockBackend,
    ) as Content).result!.content![0]!.text);
    expect(seen[0]).toMatchObject({ workplaceType: 'hybrid', directionsAny: ['backend'] });
    expect(res.results[0]).toMatchObject({ id: 'l1', workplace_type: 'hybrid', direction: 'backend' });
  });

  it('returns details with contacts as the backend provides them, and -32602 for unknown ids', async () => {
    const details = parsed(await call('get_lead_details', { id: 'lead-go' }));
    expect(details.contacts).toEqual([{ type: 'telegram', value: '@hr_go' }]);
    expect((await call('get_lead_details', { id: 'missing' })).error?.code).toBe(-32602);
  });

  it('computes market analytics', async () => {
    const stats = parsed(await call('get_market_analytics'));
    expect(stats.total_analyzed_leads).toBe(2);
    expect(stats.budget_samples_count).toBe(2);
    expect(stats.top_skills.length).toBeGreaterThan(0);
  });

  it('generates X-Ray dorks for company and role targeting', async () => {
    const res = parsed(await call('xray_generate_dorks', { company: 'ООО "Авито"', role: 'Senior Go Developer', skills: ['Kafka'] }));
    expect(res.cleanCompany).toBe('Авито');
    expect(res.roleCategory).toBe('golang');
    expect(res.dorks).toHaveLength(5);
    expect(res.dorks[0].query).toContain('site:linkedin.com/in/');
    expect(res.dorks[0].query).toContain('"Авито"');

    const err = await call('xray_generate_dorks', { company: '  ' });
    expect(err.error?.code).toBe(-32602);
  });

  it('estimates compensation through market estimator', async () => {
    const res = parsed(await call('estimate_compensation', { title: 'Senior Golang Engineer', type: 'job', skills: ['Golang'] }));
    expect(res).toHaveProperty('type', 'job');
    expect(res).toHaveProperty('period', 'month');
  });

  it('submits leads via submit_lead tool only after confirmation', async () => {
    let submitted: unknown;
    let calls = 0;
    const submitBackend: McpBackend = {
      ...backend,
      async submitLead(l) {
        calls++;
        submitted = l;
        return { ok: true, id: 'new-lead-1', status: 'inserted' };
      },
    };
    const ladder = new ConfirmationLadder();
    const args = { title: 'New Role', text: 'Work description', type: 'job', budget: 150000 };
    // First call is dry-run: held, nothing submitted.
    const held = (await handleMcpRequest(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'submit_lead', arguments: args } },
      submitBackend, { ladder },
    )) as Content;
    const heldRes = parsed(held);
    expect(heldRes.status).toBe('held');
    expect(heldRes.confirmationToken).toBeTruthy();
    expect(calls).toBe(0);
    // Confirm with the token and identical args: executed once.
    const confirmed = (await handleMcpRequest(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'submit_lead', arguments: { ...args, confirm: true, confirmation_token: heldRes.confirmationToken } } },
      submitBackend, { ladder },
    )) as Content;
    const res = parsed(confirmed);
    expect(res.status).toBe('executed');
    expect(res.result.ok).toBe(true);
    expect(res.result.id).toBe('new-lead-1');
    expect(res.actedOnBehalfOfUser).toBe(true);
    expect(submitted).toMatchObject({ title: 'New Role', type: 'job', budget: 150000 });
    expect(calls).toBe(1);
  });

  it('casts quality and verification votes via vote_lead only after confirmation', async () => {
    let voted: unknown;
    let calls = 0;
    const voteBackend: McpBackend = {
      ...backend,
      async voteLead(id, verdict, reason) {
        calls++;
        voted = { id, verdict, reason };
        return { ok: true, myVote: verdict };
      },
    };
    const ladder = new ConfirmationLadder();
    const args = { id: 'lead-go', verdict: 'useful' };
    const held = parsed((await handleMcpRequest(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'vote_lead', arguments: args } },
      voteBackend, { ladder },
    )) as Content);
    expect(held.status).toBe('held');
    expect(calls).toBe(0);
    const confirmed = parsed((await handleMcpRequest(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'vote_lead', arguments: { ...args, confirm: true, confirmation_token: held.confirmationToken } } },
      voteBackend, { ladder },
    )) as Content);
    expect(confirmed.status).toBe('executed');
    expect(confirmed.result.ok).toBe(true);
    expect(voted).toEqual({ id: 'lead-go', verdict: 'useful', reason: undefined });
    expect(calls).toBe(1);

    // Validation still rejects a bad verdict before any hold.
    const badVerdict = await handleMcpRequest(
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'vote_lead', arguments: { id: 'lead-go', verdict: 'bad_verdict' } } },
      voteBackend, { ladder },
    ) as Content;
    expect(badVerdict.error?.code).toBe(-32602);
  });

  it('replays an executed confirmation instead of re-submitting (idempotent receipt)', async () => {
    let calls = 0;
    const submitBackend: McpBackend = {
      ...backend,
      async submitLead() { calls++; return { ok: true, id: 'once', status: 'inserted' }; },
    };
    const ladder = new ConfirmationLadder();
    const args = { title: 'Once', text: 'description', type: 'job' };
    const held = parsed((await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'submit_lead', arguments: args } }, submitBackend, { ladder },
    )) as Content);
    const confirmArgs = { ...args, confirm: true, confirmation_token: held.confirmationToken };
    const first = parsed((await handleMcpRequest(
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'submit_lead', arguments: confirmArgs } }, submitBackend, { ladder },
    )) as Content);
    expect(first.status).toBe('executed');
    expect(first.replayed).toBe(false);
    const again = parsed((await handleMcpRequest(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'submit_lead', arguments: confirmArgs } }, submitBackend, { ladder },
    )) as Content);
    expect(again.status).toBe('executed');
    expect(again.replayed).toBe(true); // receipt returned, not re-executed
    expect(calls).toBe(1); // submitted exactly once

    // Changing the payload after confirmation re-arms the hold instead of executing.
    const changed = parsed((await handleMcpRequest(
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'submit_lead', arguments: { ...args, title: 'Different', confirm: true, confirmation_token: held.confirmationToken } } }, submitBackend, { ladder },
    )) as Content);
    expect(changed.status).toBe('held');
    expect(calls).toBe(1);
  });

  it('filters search_leads by company, grade, and has_budget', async () => {
    const customLeads = [
      lead({ id: 'l-senior', title: 'Senior Python Dev', company: 'Acme Corp', budget: 250000 }),
      lead({ id: 'l-junior', title: 'Junior Go Dev', company: 'Beta LLC' }),
    ];
    const customBackend: McpBackend = {
      ...backend,
      async listLeads() { return customLeads; },
    };
    const search = async (args: Record<string, unknown>) => {
      const resp = await handleMcpRequest(
        { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'search_leads', arguments: args } },
        customBackend,
      ) as Content;
      return JSON.parse(resp.result!.content![0]!.text).results.map((l: Lead) => l.id);
    };

    expect(await search({ grade: 'senior' })).toEqual(['l-senior']);
    expect(await search({ company: 'Acme' })).toEqual(['l-senior']);
    expect(await search({ has_budget: true })).toEqual(['l-senior']);
  });

  it('hides corrupt sub-floor job salaries and marks cityless gigs as remote in MCP output', async () => {
    const customLeads = [
      lead({ id: 'l-corrupt-job', type: 'job', title: 'Tecnico de Redes', budget: 50, currency: 'EUR', isRemote: false, city: 'Madeira' }),
      lead({ id: 'l-gig-remote', type: 'gig', title: 'Build Telegram Bot', budget: 300, currency: 'USD', isRemote: false, city: undefined, workplaceType: undefined }),
    ];
    const customBackend: McpBackend = {
      ...backend,
      async listLeads() { return customLeads; },
      async getLead(id: string) { return customLeads.find(l => l.id === id) ?? null; },
    };
    const searchResp = await handleMcpRequest(
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'search_leads', arguments: {} } },
      customBackend,
    ) as Content;
    const results = JSON.parse(searchResp.result!.content![0]!.text).results;
    const jobRes = results.find((r: Record<string, unknown>) => r.id === 'l-corrupt-job');
    expect(jobRes.budget).toBeUndefined();
    expect(jobRes.currency).toBeUndefined();

    const gigRes = results.find((r: Record<string, unknown>) => r.id === 'l-gig-remote');
    expect(gigRes.where).toBe('remote');
    expect(gigRes.workplace_type).toBe('remote');
    expect(gigRes.budget).toBe(300);

    const analyticsResp = await handleMcpRequest(
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'get_market_analytics', arguments: {} } },
      customBackend,
    ) as Content;
    const analytics = JSON.parse(analyticsResp.result!.content![0]!.text);
    expect(analytics.workplace).toBeDefined();
    expect(analytics.directions).toBeDefined();
    expect(analytics.ai_exposure).toBeDefined();
  });

  it('rejects unknown tools and methods', async () => {
    expect((await call('verify_lead_url', { lead_id: 'lead-go' })).error?.code).toBe(-32601);
    const resp = (await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'completion/complete' }, backend)) as Content;
    expect(resp.error?.code).toBe(-32601);
  });

  it('answers the standard capability probes with empty lists instead of an error', async () => {
    // Clients probe these on connect; -32601 made a healthy server look broken.
    const resources = (await handleMcpRequest({ jsonrpc: '2.0', id: 4, method: 'resources/list' }, backend)) as Content;
    expect(resources.error).toBeUndefined();
    expect((resources.result as { resources: unknown[] }).resources).toEqual([]);
    const prompts = (await handleMcpRequest({ jsonrpc: '2.0', id: 5, method: 'prompts/list' }, backend)) as Content;
    expect((prompts.result as { prompts: unknown[] }).prompts).toEqual([]);
  });
});
