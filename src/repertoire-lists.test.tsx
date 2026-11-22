import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { findConsolidations } from '../shared/consolidation';
import type { RepertoireReport } from '../shared/protocol';
import { buildGraph } from '../shared/repertoire';
import { findCoverageGaps } from '../shared/repertoire-audit';
import { reachProbabilities } from '../shared/soundness';
import { GapList, RuleList, WhatIfPanel } from './components/RepertoireLists';

it('renders each rule annotated with its readable description and playbook audit', () => {
  const graph = buildGraph('1. d4 Nf6 (1... e6 2. Nf3) (1... g6 2. Nf3) (1... d5 2. c4) 2. Nf3');
  const { rules, findings } = findConsolidations(graph);
  const report = { graph, rules, findings } as RepertoireReport;
  const html = renderToStaticMarkup(createElement(RuleList, { report, onView: () => {} }));

  expect(html).toContain('class="rule-description"');
  expect(html).toContain(
    'With a pawn on d4, usually develop the knight to f3 (Nf3), except c4 against …d5.',
  );
  expect(html).toContain('Playbook audit');
});

it('renders GapList and WhatIfPanel cleanly', () => {
  const graph = buildGraph('1. e4 c5 2. Nf3 Nc6 *', 'black');
  const afterC5 = Object.values(graph.nodes).find(n => n.path.join(' ') === 'e4 c5')!;
  const frequencies: Record<string, Record<string, number>> = {
    [graph.root]: { e4: 1 },
    [afterC5.key]: { Nf3: 0.7, e5: 0.02 },
  };
  const reach = reachProbabilities(graph, frequencies);
  const gaps = findCoverageGaps(graph, frequencies, reach);
  const report = {
    id: 'test-black',
    side: 'black',
    graph,
    evals: {},
    gaps,
    reach,
    reachComplete: true,
    job: {
      running: false,
      evalDone: 0,
      evalTotal: 0,
      evalStale: 0,
      frequencyDone: 1,
      frequencyTotal: 1,
      error: null,
    },
  } as unknown as RepertoireReport;

  const gapsHtml = renderToStaticMarkup(createElement(GapList, { report, onView: () => {} }));
  expect(gapsHtml).toContain('1/50');
  expect(gapsHtml).toContain('rule: Nc6');

  const whatIfHtml = renderToStaticMarkup(
    createElement(WhatIfPanel, { report, currentKey: graph.root, onView: () => {} }),
  );
  expect(whatIfHtml).toContain('Test a rule across your PGN');
});
