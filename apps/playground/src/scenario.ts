import type { LLMProvider } from '@research/llm';

// A scripted provider keeps failure demonstrations reproducible while using real tools.
export function scenario(name: string): LLMProvider {
  const first = { id: 'T1', title: 'Sum', description: 'Add 2 and 3', expectedOutcome: 'Sum',
    dependencies: [], requiredCapabilities: ['calculator'] };
  const second = { ...first, id: 'T2', title: 'Double', description: 'Double T1',
    dependencies: ['T1'], expectedOutcome: 'Twice the sum' };
  let planning = 0;
  let failed = false;
  const model = 'scripted';
  return {
    async generate() { throw new Error('Unexpected text call'); },
    async generateWithSchema(request) {
      const review = request.messages[0]?.content.startsWith('Review');
      const data = review ? { status: 'success', reason: 'Matches arithmetic' }
        : ++planning === 1 ? { tasks: [first, second] }
        : { tasks: [{ ...second, description: 'Multiply the verified sum by two' }] };
      return { model, content: JSON.stringify(data) };
    },
    async generateWithTools(request) {
      const secondTask = request.messages[1]!.content.includes('"id":"T2"');
      if (secondTask && !failed && ['retry', 'replan', 'partial'].includes(name)) {
        failed = true;
        return { model, content: 'Already done', toolCalls: [] };
      }
      if (request.messages.at(-1)?.role === 'tool') {
        const observation = JSON.parse(request.messages.at(-1)!.content) as { output: { result: number } };
        return { model, content: String(observation.output.result), toolCalls: [] };
      }
      const context: unknown = JSON.parse(request.messages[1]!.content);
      const sum = secondTask ? (context as { dependencies: { output: { answer: string } }[] })
        .dependencies[0]!.output.answer : '0';
      const args = secondTask ? { operation: 'multiply', a: Number(sum), b: 2 } : { operation: 'add', a: 2, b: 3 };
      return { model, content: '', toolCalls: [{ name: 'calculator', arguments: args }] };
    },
  };
}
