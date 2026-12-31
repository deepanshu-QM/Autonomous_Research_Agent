import type { BenchmarkReport } from './schemas.ts';
function cell(v: unknown) {
  const text = String(v ?? '');
  return '"' + (/^[=+@\-\t\r]/.test(text) ? "'" : '') + text.replaceAll('"', '""') + '"';
}
export class ReportGenerator {
  generate(r: BenchmarkReport, format: 'console' | 'json' | 'csv' | 'markdown' = 'console') {
    if (format === 'json') return JSON.stringify(r, null, 2);
    const expected =
      r.experiment.suite.tasks.length * r.experiment.settings.trials * r.experiment.configs.length;
    const rows = r.results.map((t) => [
      t.run.task,
      t.run.config,
      t.run.trial,
      t.passed,
      t.outcome,
      t.trace.ms.toFixed(1),
      t.trace.input,
      t.trace.output,
      t.trace.reason,
      t.scores
        .filter((s) => s.pass !== true)
        .map((s) => s.name)
        .join(' '),
      t.judge?.verdict,
    ]);
    const header = [
      'Task',
      'Config',
      'Trial',
      'Pass',
      'Outcome',
      'ms',
      'Input',
      'Output',
      'Reason',
      'Checks flagged',
      'Judge',
    ];
    if (format === 'csv') return [header, ...rows].map((row) => row.map(cell).join(',')).join('\n');
    const lines = [
      '# Experiment ' + r.experiment.id,
      '',
      r.results.length + ' / ' + expected + ' trials recorded',
      '',
      '| ' + header.join(' | ') + ' |',
      '|' + header.map(() => '---').join('|') + '|',
      ...rows.map((row) => '| ' + row.map((v) => v ?? 'N/A').join(' | ') + ' |'),
    ];
    for (const [name, values] of Object.entries(r.metrics)) {
      lines.push('', '## ' + name, '');
      const counts = new Map<string, number>();
      for (const t of r.results.filter((t) => t.run.config === name && !t.passed)) {
        for (const k of new Set([
          t.trace.reason,
          ...t.scores.filter((s) => s.mandatory && s.pass !== true).map((s) => s.name),
        ]))
          counts.set(k, (counts.get(k) ?? 0) + 1);
      }
      lines.push('Failures ' + JSON.stringify(Object.fromEntries(counts)), '');
      for (const [key, m] of Object.entries(values))
        if (
          format === 'markdown' ||
          ['success', 'outcome', 'p95', 'total_tokens', 'total_tools', 'total_llm'].includes(key)
        )
          lines.push(
            '- ' +
              key +
              ' ' +
              (m.value?.toFixed(3) ?? 'N/A') +
              ' (n=' +
              m.n +
              ')' +
              (m.sd != null ? ' SD ' + m.sd.toFixed(3) : '') +
              (m.ci ? ' CI ' + m.ci.join(' to ') : ''),
          );
    }
    return lines.join('\n');
  }
}
