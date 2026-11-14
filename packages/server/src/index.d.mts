import type { IncomingMessage, ServerResponse } from 'node:http';
export interface Principal { issuer: string; subject: string }
export interface AuthConfig { profile: string; issuer: string; jwksUrl: string; audience?: string; clientId?: string; requiredScope: string }
export function authConfig(env: Record<string, string | undefined>): AuthConfig;
export function createAuthenticator(config: AuthConfig, jose: unknown): (authorization: string | undefined) => Promise<Principal>;
export class PrismaWorkflowRepository {
  constructor(prisma: unknown);
  assertRuntime(): Promise<void>;
}
export class WorkflowService { constructor(repository: PrismaWorkflowRepository, options?: { clock?: () => number; ciEvidence?: CiEvidenceService | null }); }
export interface CiConfig { source: string; sources: string[]; fake: boolean; label: string; key: Buffer }
export function ciConfig(env: Record<string, string | undefined>): CiConfig | null;
export class PrismaCiRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class CiEvidenceService { constructor(repository: PrismaCiRepository, options: { config: CiConfig; clock?: () => number }); }
export function createCiEvidenceHandler(options: {
  service: CiEvidenceService;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
export class PrismaTeamRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class TeamService { constructor(repository: PrismaTeamRepository); }
export function createHttpHandler(options: {
  service: WorkflowService;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
  teamService?: TeamService | null;
  githubService?: GitHubEvidenceService | null;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
export interface GitHubConnection {
  readonly orgId: string; readonly projectId: string; readonly repository: string; readonly repositoryId: number;
  readonly workflowIds: readonly number[]; readonly requiredJobs: readonly string[]; readonly events: readonly string[]; readonly tokenEnv: string;
}
export function githubConnections(env: Record<string, string | undefined>): readonly GitHubConnection[];
export class GitHubEvidenceService { constructor(workflow: WorkflowService, connections: readonly GitHubConnection[]); }
export class PrismaEvidenceJournalRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class EvidenceJournalService { constructor(repository: PrismaEvidenceJournalRepository, collector: GitHubEvidenceService | null); }
export function createEvidenceJournalHandler(options: {
  service: EvidenceJournalService;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
export class PrismaOrganizationDirectory { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class OrganizationDirectoryService { constructor(repository: PrismaOrganizationDirectory); }
export function createOrganizationDirectoryHandler(options: {
  service: OrganizationDirectoryService;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
}): (req: IncomingMessage, res: ServerResponse) => Promise<void>;
export interface InvitationConfig { issuer: string; userinfoUrl: string; key: Buffer }
export function invitationConfig(env: Record<string, string | undefined>): InvitationConfig | null;
export class InvitationIdentity { constructor(config: InvitationConfig); }
export class PrismaInvitationRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class InvitationService { constructor(repository: PrismaInvitationRepository, options: { key: Buffer; identity: InvitationIdentity }); }
export function createInvitationHandler(options: {
  service: InvitationService;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
export class PrismaLifecycleRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class LifecycleService { constructor(repository: PrismaLifecycleRepository); }
export function createLifecycleHandler(options: {
  service: LifecycleService;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
export interface ByokConfig { readonly localEndpoints: readonly string[] }
export interface AiConfig { provider: string; model: string | null; fake: boolean; regions: string[]; byok: ByokConfig | null; dailyRequests: number; dailyTokens: number; maxOutputTokens: number; timeoutMs: number }
export function aiConfig(env: Record<string, string | undefined>): AiConfig | null;
export interface AiProvider { provider: string; model: string; fake: boolean }
export function createProvider(config: AiConfig, options?: { fetcher?: typeof fetch }): AiProvider | null;
export class FakeProvider implements AiProvider { provider: string; model: string; fake: boolean; constructor(options?: { mode?: string }); }
export class AnthropicProvider implements AiProvider { provider: string; model: string; fake: boolean; constructor(options: { apiKey: string; model: string; fetcher?: typeof fetch }); }
export class PrismaAiRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class PrismaByokRepository { constructor(prisma: unknown); assertRuntime(): Promise<void>; }
export class UsageRecorder { constructor(repository: PrismaByokRepository, options?: { clock?: () => number }); }
export class ByokService { constructor(repository: PrismaByokRepository, options: { config: ByokConfig | null; fetcher?: typeof fetch }); readonly keysEnabled: boolean; readonly usageRecorder: UsageRecorder; }
export class AiAssistService { constructor(repository: PrismaAiRepository, options: { config: AiConfig; provider: AiProvider | null; byok?: ByokService | null; usage?: UsageRecorder | null; onError?: (event: { code: string; runId: string; orgId: string; cause: string }) => void }); }
export function createAiHandler(options: {
  service: AiAssistService;
  byok?: ByokService | null;
  authenticate: (authorization: string | undefined) => Promise<Principal>;
  onError?: (event: { requestId: string; code: string }) => void;
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
