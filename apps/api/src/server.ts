import { buildApp } from './app.ts';

const app = buildApp();

try {
  const address = await app.listen({ host: '127.0.0.1', port: 3000 });
  console.log(`Listening at ${address}`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
