// Cross-platform CLI entry: use the same optional root .env as Nest, without a shell.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
try { process.loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url))); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
const require = createRequire(import.meta.url);
// Resolve through package.json + bin: newer Prisma versions export a types-only entry that require.resolve('prisma') cannot load.
const prismaPackage = require.resolve('prisma/package.json');
const prismaBin = fileURLToPath(new URL(JSON.parse(readFileSync(prismaPackage, 'utf8')).bin.prisma, pathToFileURL(prismaPackage)));
const child = spawn(process.execPath, [prismaBin, ...process.argv.slice(2)], { stdio: 'inherit', env: process.env });
child.once('error', () => { console.error('Prisma CLI could not start. Install the declared dependencies first.'); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });
