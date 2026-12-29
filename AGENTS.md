# Engineering rules

- Show an implementation plan before editing. Explain important design choices, trade-offs and how to verify them so the owner can learn the codebase.
- Work only on the requested milestone. Obtain explicit permission before implementing future components. Milestone 3 adds structured outputs and schema validation to the provider-independent LLM gateway. Keep agent-core empty and Fastify limited to health checks. Action and decomposition examples only print data.
- Use pnpm workspaces and strict TypeScript. Keep runnable services in apps and reusable logic in packages. Keep HTTP startup separate from app creation.
- Build the agent runtime from scratch. Never use LangChain, LangGraph, CrewAI or other agent orchestration frameworks.
- The planned stack is React with TypeScript, Node.js with Fastify, PostgreSQL with pgvector and local Ollama. Leave the frontend, persistence, other providers, tools, memory, planning and autonomous loop unimplemented until requested. Mock HTTP in LLM tests.
- Prefer small readable modules. Introduce abstractions only for concrete requirements. Keep transport and infrastructure details out of agent-core.
- Add Vitest coverage for important behavior. Use Fastify injection for route tests and release resources after tests.
- Run `pnpm typecheck`, `pnpm test` and `pnpm build` from the root after code changes. Report failures and unverified behavior. Update the README when files, commands or architecture change.
- Commit the pnpm lockfile with dependency changes. Keep secrets, installed dependencies and generated output out of version control.
