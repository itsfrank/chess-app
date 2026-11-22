import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RepertoireRulesScreen } from './components/RepertoireRules';

describe('RepertoireRulesScreen', () => {
  it('renders the consolidated White 1. d4 Catalan-ish ruleset with all four sections', () => {
    const html = renderToStaticMarkup(
      createElement(RepertoireRulesScreen, {
        modeSwitch: createElement('nav', null, 'Rules'),
        initialSide: 'white',
      }),
    );

    expect(html).toContain('1. d4 Catalan-ish');
    expect(html).toContain('Move 2 (after 1. d4)');
    expect(html).toContain('Universal Tactical &amp; Structural Triggers');
    expect(html).toContain('Special Replies to 1. d4 d5 2. c4');
    expect(html).toContain('Core Fianchetto Plan');
    expect(html).toContain('Kick with Ne5 first');
    expect(html).toContain('7. Qc2');
    expect(html).toContain('7. Nc3');
    expect(html).toContain('Quiz me');
    expect(html).toContain('Sync checklist');
  });

  it('renders the consolidated Black 1. e4 c5 Accelerated Dragon-ish ruleset with all three sections', () => {
    const html = renderToStaticMarkup(
      createElement(RepertoireRulesScreen, {
        modeSwitch: createElement('nav', null, 'Rules'),
        initialSide: 'black',
      }),
    );

    expect(html).toContain('1. e4 c5 Accelerated Dragon-ish');
    expect(html).toContain('Move 2 (after 1. e4 c5)');
    expect(html).toContain('Core Accelerated Dragon Setup');
    expect(html).toContain('Universal Triggers &amp; Middlegame Rules');
    expect(html).toContain('2…Nf6');
    expect(html).toContain('Quiz me');
    expect(html).toContain('Sync checklist');
  });
});
