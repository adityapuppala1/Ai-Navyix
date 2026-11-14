import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule, RuntimeStatus } from './modules/app.module';

async function bootstrap(): Promise<void> {
  // The bounded workflow HTTP handler consumes its own JSON body.
  const app = await NestFactory.create(AppModule, { bufferLogs: true, bodyParser: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  app.enableShutdownHooks();
  const status = app.get(RuntimeStatus);
  const enabled = process.env.NAVYIX_API_ENABLED;
  if (enabled && !['true', 'false'].includes(enabled)) throw new Error('NAVYIX_API_ENABLED must be true or false.');
  const teamEnabled = process.env.NAVYIX_TEAM_ENABLED;
  if (teamEnabled && !['true', 'false'].includes(teamEnabled)) throw new Error('NAVYIX_TEAM_ENABLED must be true or false.');
  if (teamEnabled === 'true' && enabled !== 'true') throw new Error('Team management requires the authenticated API.');
  const githubEnabled = process.env.NAVYIX_GITHUB_ENABLED;
  if (githubEnabled && !['true', 'false'].includes(githubEnabled)) throw new Error('NAVYIX_GITHUB_ENABLED must be true or false.');
  if (githubEnabled === 'true' && enabled !== 'true') throw new Error('GitHub evidence requires the authenticated API.');
  const journalEnabled = process.env.NAVYIX_JOURNAL_ENABLED;
  if (journalEnabled && !['true', 'false'].includes(journalEnabled)) throw new Error('NAVYIX_JOURNAL_ENABLED must be true or false.');
  if (journalEnabled === 'true' && enabled !== 'true') throw new Error('Evidence history requires the authenticated API.');
  const directoryEnabled = process.env.NAVYIX_DIRECTORY_ENABLED;
  if (directoryEnabled && !['true', 'false'].includes(directoryEnabled)) throw new Error('NAVYIX_DIRECTORY_ENABLED must be true or false.');
  if (directoryEnabled === 'true' && enabled !== 'true') throw new Error('Organization directory requires the authenticated API.');
  const invitationsEnabled = process.env.NAVYIX_INVITATIONS_ENABLED;
  if (invitationsEnabled && !['true', 'false'].includes(invitationsEnabled)) throw new Error('NAVYIX_INVITATIONS_ENABLED must be true or false.');
  if (invitationsEnabled === 'true' && enabled !== 'true') throw new Error('Invitations require the authenticated API.');
  const lifecycleEnabled = process.env.NAVYIX_LIFECYCLE_ENABLED;
  if (lifecycleEnabled && !['true', 'false'].includes(lifecycleEnabled)) throw new Error('NAVYIX_LIFECYCLE_ENABLED must be true or false.');
  if (lifecycleEnabled === 'true' && enabled !== 'true') throw new Error('Organization lifecycle requires the authenticated API.');
  const aiEnabled = process.env.NAVYIX_AI_ENABLED;
  if (aiEnabled && !['true', 'false'].includes(aiEnabled)) throw new Error('NAVYIX_AI_ENABLED must be true or false.');
  if (aiEnabled === 'true' && enabled !== 'true') throw new Error('AI assistance requires the authenticated API.');
  const ciEnabled = process.env.NAVYIX_CI_EVIDENCE_ENABLED;
  if (ciEnabled && !['true', 'false'].includes(ciEnabled)) throw new Error('NAVYIX_CI_EVIDENCE_ENABLED must be true or false.');
  if (ciEnabled === 'true' && enabled !== 'true') throw new Error('CI evidence requires the authenticated API.');
  let disconnect: (() => Promise<void>) | undefined;
  try {
    if (enabled === 'true') {
      const [{ PrismaClient }, jose, runtime] = await Promise.all([
        import('@prisma/client'), import('jose'), import('@navyix/server')
      ]);
      const config = runtime.authConfig(process.env);
      const database = new PrismaClient();
      disconnect = () => database.$disconnect();
      await database.$connect();
      const repository = new runtime.PrismaWorkflowRepository(database);
      await repository.assertRuntime();
      let teamService: InstanceType<typeof runtime.TeamService> | null = null;
      if (teamEnabled === 'true') {
        const teamRepository = new runtime.PrismaTeamRepository(database);
        await teamRepository.assertRuntime();
        teamService = new runtime.TeamService(teamRepository);
      }
      if (invitationsEnabled === 'true') {
        const invitationConfig = runtime.invitationConfig(process.env);
        if (!invitationConfig) throw new Error('Invitation configuration is missing.');
        const invitationRepository = new runtime.PrismaInvitationRepository(database);
        await invitationRepository.assertRuntime();
        app.use('/v1', runtime.createInvitationHandler({
          service: new runtime.InvitationService(invitationRepository, {
            key: invitationConfig.key, identity: new runtime.InvitationIdentity(invitationConfig)
          }),
          authenticate: runtime.createAuthenticator(config, jose),
          onError: event => console.error(JSON.stringify(event))
        }));
      }
      if (lifecycleEnabled === 'true') {
        const lifecycleRepository = new runtime.PrismaLifecycleRepository(database);
        await lifecycleRepository.assertRuntime();
        // Mounted before the ordinary /v1/orgs handler; unrelated routes pass through.
        app.use('/v1', runtime.createLifecycleHandler({
          service: new runtime.LifecycleService(lifecycleRepository),
          authenticate: runtime.createAuthenticator(config, jose),
          onError: event => console.error(JSON.stringify(event))
        }));
      }
      // G5 approved-source AI drafts: off unless NAVYIX_AI_ENABLED=true; misconfiguration fails closed.
      const ai = runtime.aiConfig(process.env);
      if (ai) {
        const aiRepository = new runtime.PrismaAiRepository(database);
        await aiRepository.assertRuntime();
        // Organization provider keys (BYOK) and per-call usage: on when NAVYIX_AI_KEY_ENCRYPTION_KEY is set.
        // Usage rows are written for every provider call, including the environment-configured provider.
        const byokRepository = new runtime.PrismaByokRepository(database);
        await byokRepository.assertRuntime();
        // Usage and prices always work; credential operations need NAVYIX_AI_KEY_ENCRYPTION_KEY (otherwise KEYS_DISABLED).
        const byok = new runtime.ByokService(byokRepository, { config: ai.byok ?? null });
        app.use('/v1', runtime.createAiHandler({
          service: new runtime.AiAssistService(aiRepository, { config: ai, provider: runtime.createProvider(ai),
            byok: byok.keysEnabled ? byok : null, usage: byok.usageRecorder,
            // A usage row that could not be written after a real provider call is logged with the run id (no key material).
            onError: event => console.error(JSON.stringify(event)) }),
          byok,
          authenticate: runtime.createAuthenticator(config, jose),
          onError: event => console.error(JSON.stringify(event))
        }));
      }
      if (directoryEnabled === 'true') {
        const directoryRepository = new runtime.PrismaOrganizationDirectory(database);
        await directoryRepository.assertRuntime();
        app.use('/v1/me', runtime.createOrganizationDirectoryHandler({
          service: new runtime.OrganizationDirectoryService(directoryRepository),
          authenticate: runtime.createAuthenticator(config, jose),
          onError: event => console.error(JSON.stringify(event))
        }));
      }
      // G5 part 2 signed CI evidence: off unless NAVYIX_CI_EVIDENCE_ENABLED=true; misconfiguration fails closed.
      // Only the labelled local fake source exists; deliveries are cited by readiness but never as independent evidence.
      const ci = runtime.ciConfig(process.env);
      let ciService: InstanceType<typeof runtime.CiEvidenceService> | null = null;
      if (ci) {
        const ciRepository = new runtime.PrismaCiRepository(database);
        await ciRepository.assertRuntime();
        ciService = new runtime.CiEvidenceService(ciRepository, { config: ci });
        app.use('/v1', runtime.createCiEvidenceHandler({
          service: ciService,
          authenticate: runtime.createAuthenticator(config, jose),
          onError: event => console.error(JSON.stringify(event))
        }));
      }
      const service = new runtime.WorkflowService(repository, { ciEvidence: ciService });
      const githubService = githubEnabled === 'true' ? new runtime.GitHubEvidenceService(service, runtime.githubConnections(process.env)) : null;
      if (journalEnabled === 'true') {
        const journalRepository = new runtime.PrismaEvidenceJournalRepository(database);
        await journalRepository.assertRuntime();
        app.use('/v1/orgs', runtime.createEvidenceJournalHandler({
          service: new runtime.EvidenceJournalService(journalRepository, githubService),
          authenticate: runtime.createAuthenticator(config, jose),
          onError: event => console.error(JSON.stringify(event))
        }));
      }
      app.use('/v1/orgs', runtime.createHttpHandler({
        service, teamService, githubService,
        authenticate: runtime.createAuthenticator(config, jose),
        onError: event => console.error(JSON.stringify(event))
      }));
      status.enabled = true;
      status.check = async () => { await database.$queryRaw`SELECT 1`; };
      app.getHttpServer().once('close', () => { void database.$disconnect(); });
    }
    // No wildcard CORS, cookie authentication, role headers or development auth bypass.
    const server = app.getHttpServer();
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.maxHeadersCount = 64;
    const port = Number(process.env.API_PORT || 4000);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid API_PORT.');
    await app.listen(port, process.env.API_HOST || '127.0.0.1');
  } catch (error) {
    await disconnect?.();
    await app.close();
    throw error;
  }
}
void bootstrap().catch(() => {
  // Database connection errors can contain credentials; do not print raw startup errors.
  console.error('Navyix API startup failed. Check database role/migrations and OIDC settings against docs/SERVER_WORKFLOW.md.');
  process.exitCode = 1;
});
