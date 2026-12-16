import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { PICKED_HEAD, pickBlock, pickLines, pickName, pickScript, sourceOf, splitPicks, type Picked } from './picker.ts';
import { excerptOf } from './quote.ts';

const pick = (over: Partial<Picked> = {}): Picked => ({
  url: 'https://box.tailXXXX.ts.net:8443/versions.html',
  title: 'Hire a Bot: 4 versions',
  tag: 'a',
  classes: ['btn', 'primary'],
  selector: 'section.v-b > a.btn.primary',
  path: 'main > section.v-b > a.btn.primary',
  text: 'Open B live',
  html: '<a class="btn primary" href="/b">Open B live</a>',
  rect: { x: 1487, y: 668, width: 143, height: 44 },
  visible: { x: 1487, y: 668, width: 143, height: 44 },
  viewport: { width: 1100, height: 900 },
  dpr: 2,
  styles: { display: 'inline-flex', padding: '10px 18px', color: 'rgb(255, 255, 255)' },
  ...over,
});

test('one element: its image, the tag with text, page, selector, box, styles, html', () => {
  const lines = pickLines(pick(), 2);
  assert.equal(lines[0], '- [image #2]: <a class="btn primary"> "Open B live"');
  assert.equal(lines[1], '  page: Hire a Bot: 4 versions · https://box.tailXXXX.ts.net:8443/versions.html');
  assert.equal(lines[2], '  selector: section.v-b > a.btn.primary');
  assert.ok(lines.includes('  box: 143×44 px at 1487,668 in a 1100×900 viewport @2x'));
  assert.ok(lines.includes('  styles: display: inline-flex; padding: 10px 18px; color: rgb(255, 255, 255)'));
  assert.equal(lines[lines.length - 1], '  html: <a class="btn primary" href="/b">Open B live</a>');
});

test('the component and where it is written, when the page says it', () => {
  const c = { framework: 'react' as const, chain: ['VersionCard', 'HirePage'], file: 'web/Bots.tsx', line: 120, column: 7 };
  assert.equal(sourceOf(c), 'web/Bots.tsx:120:7');
  assert.equal(sourceOf({ framework: 'vue', chain: ['X'] }), '');
  const lines = pickLines(pick({ component: c }), 1);
  assert.ok(lines.includes('  react: <VersionCard> in <HirePage> · written at web/Bots.tsx:120:7'));
});

test('no screenshot: "element" instead of an image; out of view and frames say so', () => {
  const lines = pickLines(pick({ visible: null, frame: 'https://other.example/x' }), 0);
  assert.match(lines[0], /^- element: <a /);
  assert.ok(lines.some((l) => l.includes('(out of view)')));
  assert.ok(lines.some((l) => l.includes('inside a frame of another site (https://other.example/x)')));
});

test('no text: the label (aria-label, alt, title) names it', () => {
  const lines = pickLines(pick({ text: '', label: 'Close dialog', tag: 'button', classes: [] }), 1);
  assert.equal(lines[0], '- [image #1]: <button> "Close dialog"');
});

test('a long text and HTML are cut on one line', () => {
  const lines = pickLines(pick({ text: 'word '.repeat(100), html: `<div>${'x'.repeat(3000)}</div>` }), 1);
  assert.ok(lines[0].length < 200);
  assert.ok(lines[lines.length - 1].length < 1600);
  assert.ok(lines.every((l) => !l.slice(1).includes('\n')));
});

test('the block reads back: the text stays the person\'s, each element a row', () => {
  const block = pickBlock([
    { pick: pick(), n: 1 },
    { pick: pick({ text: 'Back', selector: 'nav > a', component: { framework: 'react', chain: ['Nav'], file: 'src/Nav.tsx', line: 9 } }), n: 2 },
  ]);
  assert.ok(block.startsWith(PICKED_HEAD));
  const text = `Make [image #1] like [image #2]\n\n${block}\n\nAttached files (open them with the Read tool):\n- /tmp/a.png (image #1)\n- /tmp/b.png (image #2)`;
  const { body, picks } = splitPicks(text);
  assert.equal(body, 'Make [image #1] like [image #2]\n\nAttached files (open them with the Read tool):\n- /tmp/a.png (image #1)\n- /tmp/b.png (image #2)');
  assert.equal(picks.length, 2);
  assert.deepEqual(picks[0], { n: 1, what: '<a class="btn primary"> "Open B live"', source: '', selector: 'section.v-b > a.btn.primary', url: 'https://box.tailXXXX.ts.net:8443/versions.html' });
  assert.equal(picks[1].source, 'src/Nav.tsx:9');
  assert.equal(picks[1].selector, 'nav > a');
});

test('only elements, no text: the message is the block alone', () => {
  const text = pickBlock([{ pick: pick(), n: 1 }]);
  const { body, picks } = splitPicks(text);
  assert.equal(body, '');
  assert.equal(picks.length, 1);
});

test('a message without a block is left alone; an empty list makes no block', () => {
  assert.deepEqual(splitPicks('just text'), { body: 'just text', picks: [] });
  assert.equal(pickBlock([]), '');
});

test('a quote of a message never carries its block', () => {
  const text = `Bigger please\n\n${pickBlock([{ pick: pick(), n: 1 }])}`;
  assert.equal(excerptOf(text), 'Bigger please');
});

test('the page script is one expression that calls the function with its options', () => {
  const s = pickScript({ stop: true });
  assert.ok(s.startsWith('(function pickInPage(') || s.startsWith('(function'));
  assert.ok(s.endsWith('({"stop":true})'));
  // Self-contained: it parses on its own.
  assert.doesNotThrow(() => new Function(`return ${s.replace(/\(\{"stop":true\}\)$/, '')}`));
});

// The same cases the phone apps read back (ios/TaskdeskTests/PicksTests.swift): change them together.
test('the shared cases of web/picker.cases.json', () => {
  const { cases } = JSON.parse(fs.readFileSync(new URL('./picker.cases.json', import.meta.url), 'utf8')) as {
    cases: Array<{ name: string; text: string; body: string; picks: ReturnType<typeof splitPicks>['picks'] }>;
  };
  assert.ok(cases.length >= 5);
  for (const c of cases) assert.deepEqual(splitPicks(c.text), { body: c.body, picks: c.picks }, c.name);
});

test('pickName: the last step of the selector, short', () => {
  assert.equal(pickName('div.card'), 'div.card');
  assert.equal(pickName('main > section:nth-child(2) > button.btn.primary'), 'button.btn.primary');
  assert.equal(pickName('ul > li:nth-of-type(3)'), 'li');
  assert.equal(pickName('div.a-very-long-class-name-that-goes-on-and-on'), 'div.a-very-long-class-name-…');
  assert.equal(pickName(''), '');
});

test('a marked area says so in the block, after the selector', () => {
  const p = pick({ area: { x: 10, y: 20, width: 300, height: 120 } });
  const lines = pickLines(p, 1);
  const i = lines.findIndex((l) => l.startsWith('  area: '));
  assert.ok(i > lines.findIndex((l) => l.startsWith('  selector: ')));
  assert.match(lines[i], /marked 300×120 px at 10,20/);
});

test('a comment on an element without a screenshot stays with it in the block', () => {
  const lines = pickLines(pick({ comment: 'Make it   bigger' }), 0);
  assert.ok(lines.includes('  comment: Make it bigger'));
});

test('pickInPage builds matching selectors for data-testid, data-test, and data-cy', async () => {
  type FakeEl = {
    nodeType: 1;
    tagName: string;
    id: string;
    classList: string[];
    children: FakeEl[];
    parentElement: FakeEl | null;
    outerHTML: string;
    textContent: string;
    getAttribute: (name: string) => string | null;
    getRootNode: () => unknown;
    getBoundingClientRect: () => { left: number; top: number; width: number; height: number };
  };

  const pickWithDom = async (build: (el: (tag: string, attrs?: Record<string, string>, children?: FakeEl[]) => FakeEl) => FakeEl) => {
    const all: FakeEl[] = [];
    const doc = {
      title: 'Test',
      adoptedStyleSheets: [] as unknown[],
      documentElement: { append() {} },
      createElement: () => ({ style: {}, textContent: '', attachShadow: () => ({ append() {} }), remove() {} }),
      elementFromPoint: () => target,
      querySelectorAll(sel: string) {
        const steps = sel.split(' > ');
        const matchStep = (node: FakeEl, step: string): boolean => {
          const m = /^([a-z0-9-]+)?(?:\[([a-z0-9-]+)="((?:\\.|[^"\\])*)"\])?(?::nth-of-type\((\d+)\))?$/i.exec(step);
          if (!m) throw new SyntaxError(`Unsupported or invalid selector: ${step}`);
          const [, tag, attr, rawVal, nth] = m;
          if (tag && node.tagName.toLowerCase() !== tag.toLowerCase()) return false;
          if (attr && node.getAttribute(attr) !== rawVal.replace(/\\(.)/g, '$1')) return false;
          if (nth) {
            const sibs = node.parentElement ? node.parentElement.children.filter((s) => s.tagName === node.tagName) : [node];
            if (sibs.indexOf(node) + 1 !== Number(nth)) return false;
          }
          return true;
        };
        return all.filter((node) => {
          let cur: FakeEl | null = node;
          for (let i = steps.length - 1; i >= 0; i--) {
            if (!cur || !matchStep(cur, steps[i])) return false;
            cur = cur.parentElement;
          }
          return true;
        });
      },
    };

    const el = (tag: string, attrs: Record<string, string> = {}, children: FakeEl[] = []): FakeEl => {
      const node: FakeEl = {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        id: attrs.id ?? '',
        classList: [],
        children,
        parentElement: null,
        outerHTML: `<${tag}></${tag}>`,
        textContent: '',
        getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null),
        getRootNode: () => doc,
        getBoundingClientRect: () => ({ left: 10, top: 10, width: 80, height: 30 }),
      };
      for (const c of children) c.parentElement = node;
      all.push(node);
      return node;
    };

    const target = build(el);
    const listeners = new Map<string, (e: unknown) => void>();
    const win = {
      frames: { length: 0 },
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
    };

    const g = globalThis as unknown as Record<string, unknown>;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const setGlobal = (key: string, val: unknown) => {
      saved.set(key, Object.getOwnPropertyDescriptor(g, key));
      Object.defineProperty(g, key, { value: val, configurable: true, writable: true });
    };
    setGlobal('window', win);
    setGlobal('document', doc);
    setGlobal('innerWidth', 1200);
    setGlobal('innerHeight', 800);
    setGlobal('devicePixelRatio', 1);
    setGlobal('location', { href: 'http://localhost:5173/' });
    setGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
    setGlobal('HTMLIFrameElement', class {});
    setGlobal('HTMLFrameElement', class {});
    try {
      const pending = (new Function(`return ${pickScript()}`) as () => Promise<Picked | null>)();
      listeners.get('click')?.({ button: 0, clientX: 20, clientY: 20, shiftKey: false, view: win, preventDefault() {}, stopImmediatePropagation() {} });
      return await pending;
    } finally {
      for (const [key, desc] of saved) {
        if (desc) Object.defineProperty(g, key, desc);
        else delete g[key];
      }
    }
  };

  const byTestId = await pickWithDom((el) => {
    const btn = el('button', { 'data-testid': 'primary-id', 'data-test': 'secondary-test', 'data-cy': 'tertiary-cy' });
    el('body', {}, [el('div', {}, [btn])]);
    return btn;
  });
  assert.equal(byTestId?.selector, 'button[data-testid="primary-id"]');

  const byTest = await pickWithDom((el) => {
    const btn = el('button', { 'data-test': 'save-btn' });
    el('body', {}, [el('div', {}, [btn])]);
    return btn;
  });
  assert.equal(byTest?.selector, 'button[data-test="save-btn"]');

  const byCy = await pickWithDom((el) => {
    const btn = el('button', { 'data-cy': 'submit-order' });
    el('body', {}, [el('div', {}, [btn])]);
    return btn;
  });
  assert.equal(byCy?.selector, 'button[data-cy="submit-order"]');

  const priority = await pickWithDom((el) => {
    const btn = el('button', { 'data-testid': '', 'data-test': 'fallback-test', 'data-cy': 'ignored-cy' });
    el('body', {}, [btn]);
    return btn;
  });
  assert.equal(priority?.selector, 'button[data-test="fallback-test"]');

  const nested = await pickWithDom((el) => {
    const label = el('span');
    el('body', {}, [el('div', { 'data-cy': 'card-a' }, [label]), el('div', { 'data-cy': 'card-b' }, [el('span')])]);
    return label;
  });
  assert.equal(nested?.selector, 'div[data-cy="card-a"] > span');

  const escaped = await pickWithDom((el) => {
    const btn = el('button', { 'data-test': 'say "hi" \\ bye' });
    el('body', {}, [btn]);
    return btn;
  });
  assert.equal(escaped?.selector, 'button[data-test="say \\"hi\\" \\\\ bye"]');
});
