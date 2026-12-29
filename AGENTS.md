# Engineering rules

- Show an implementation plan before editing. Explain important design choices, trade-offs and how to verify them so the owner can learn the codebase.
- Work only on the requested milestone. Obtain explicit permission before implementing future components. Milestone 6 adds structured plans, dependency validation and simulated scheduling. Preserve both previous runtime entry points. Keep Fastify limited to health checks.
- Use pnpm workspaces and strict TypeScript. Keep runnable services in apps and reusable logic in packages. Keep HTTP startup separate from app creation.
- Build the agent runtime from scratch. Never use LangChain, LangGraph, CrewAI or other agent orchestration frameworks.
- Use Bun for the playground, Node.js with Fastify for health checks and local Ollama for inference. Keep tools provider-independent, deny missing grants and validate arguments and outputs. Never execute model-generated code. Restrict tools to arithmetic, UTC time and text counts. Leave React, PostgreSQL with pgvector, other providers, persistent memory and multi-agent systems unimplemented until requested. Mock HTTP in LLM tests.
- Keep planning free of tool execution, automatic replanning and persistent side effects. The planner reads only authorized tool descriptions. Keep plan definitions separate from scheduler-owned state. Use bounded generation attempts and deterministic graph tests.
- Keep budgets and permissions under application control. Propagate cancellation, preserve call IDs, record observable events only and keep conversation history local to each run. Test the loop with scripted provider replies.
- Prefer small readable modules. Introduce abstractions only for concrete requirements. Keep transport and infrastructure details out of agent-core.
- Add Vitest coverage for important behavior. Use Fastify injection for route tests and release resources after tests.
- Run `pnpm typecheck`, `pnpm test` and `pnpm build` from the root after code changes. Report failures and unverified behavior. Update the README when files, commands or architecture change.
- Commit the pnpm lockfile with dependency changes. Keep secrets, installed dependencies and generated output out of version control.
