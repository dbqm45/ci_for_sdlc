import { describe, expect, it } from 'vitest';
import { htmlToText } from '../src/index.js';

// Confluence storage format writes typographic characters as named entities (`—` comes back as `&mdash;`).
describe('htmlToText: entities', () => {
  it.each([
    { id: 'named', html: '<p>POST /payments &mdash; creates a charge</p>', expected: 'POST /payments — creates a charge' },
    { id: 'typographic', html: '<p>&bdquo;tak&rdquo; &ndash; 5&nbsp;z&#322; &hellip; &rsquo;</p>', expected: '„tak” – 5 zł … ’' },
    { id: 'basic', html: '<p>a &lt;b&gt; &amp; &quot;c&quot; &#39;d&#39;</p>', expected: 'a <b> & "c" \'d\'' },
    { id: 'numeric', html: '<p>&#8212; &#x2014; &#X2014;</p>', expected: '— — —' },
    { id: 'decoded once', html: '<p>&amp;lt;p&amp;gt; &amp;mdash;</p>', expected: '&lt;p&gt; &mdash;' },
    { id: 'unknown kept', html: '<p>&bogus; &#xZZ; &#99999999;</p>', expected: '&bogus; &#xZZ; &#99999999;' },
  ])('$id', ({ html, expected }) => {
    expect(htmlToText(html)).toBe(expected);
  });
});

// Confluence parameter tables: a row with its header reads as a sentence (TODO: "Tabele w Confluence z nagłówkami").
describe('htmlToText: tables', () => {
  const t = (rows: string) => `<p>Limits:</p><table><tbody>${rows}</tbody></table><p>End.</p>`;
  it.each([
    {
      id: 'header row of th',
      html: t('<tr><th>Plan</th><th>Limit EU</th><th>Limit US</th></tr><tr><td>Pro</td><td>5</td><td>10</td></tr><tr><td>Free</td><td>1</td><td>2</td></tr>'),
      expected: 'Limits:\nPlan: Pro; Limit EU: 5; Limit US: 10\nPlan: Free; Limit EU: 1; Limit US: 2\nEnd.',
    },
    {
      id: 'thead with td cells',
      html: '<table><thead><tr><td><p><strong>Parameter</strong></p></td><td>Value</td></tr></thead><tbody><tr><td>Timeout</td><td>30 s</td></tr></tbody></table>',
      expected: 'Parameter: Timeout; Value: 30 s',
    },
    {
      id: 'no header stays as today',
      html: t('<tr><td>Pro</td><td>5</td></tr><tr><td>Free</td><td>1</td></tr>'),
      expected: 'Limits:\nPro 5\nFree 1\nEnd.',
    },
    {
      id: 'first row mixing th and td is no header',
      html: t('<tr><th>Plan</th><td>Pro</td></tr><tr><th>Limit</th><td>5</td></tr>'),
      expected: 'Limits:\nPlan Pro\nLimit 5\nEnd.',
    },
    {
      id: 'header colspan names every column it spans',
      html: '<table><thead><tr><th rowspan="2">Plan</th><th colspan="2">Limit</th></tr><tr><th>EU</th><th>US</th></tr></thead><tbody><tr><td>Pro</td><td>5</td><td>10</td></tr></tbody></table>',
      expected: 'Plan: Pro; Limit EU: 5; Limit US: 10',
    },
    {
      id: 'merged rows repeat their value',
      html: t('<tr><th>Plan</th><th>Region</th><th>Limit</th></tr><tr><td rowspan="2">Pro</td><td>EU</td><td>5</td></tr><tr><td>US</td><td>10</td></tr>'),
      expected: 'Limits:\nPlan: Pro; Region: EU; Limit: 5\nPlan: Pro; Region: US; Limit: 10\nEnd.',
    },
    {
      id: 'merged data cell repeats its headers',
      html: t('<tr><th>Plan</th><th>Limit EU</th><th>Limit US</th></tr><tr><td>Pro</td><td colspan="2">5</td></tr>'),
      expected: 'Limits:\nPlan: Pro; Limit EU / Limit US: 5\nEnd.',
    },
    {
      id: 'empty cells and headers',
      html: t('<tr><th>Plan</th><th></th><th>Note</th></tr><tr><td>Pro</td><td>x</td><td></td></tr>'),
      expected: 'Limits:\nPlan: Pro; x\nEnd.',
    },
    {
      id: 'entities and markup in cells',
      html: t('<tr><th>Rule</th><th>Value</th></tr><tr><td>a &lt;b&gt; &amp;amp;</td><td>5&nbsp;z&#322;<br/>net</td></tr>'),
      expected: 'Limits:\nRule: a <b> &amp;; Value: 5 zł net\nEnd.',
    },
    {
      id: 'nested table is the cell text',
      html: t('<tr><th>Plan</th><th>Details</th></tr><tr><td>Pro</td><td><table><tr><th>Seats</th></tr><tr><td>5</td></tr></table></td></tr>'),
      expected: 'Limits:\nPlan: Pro; Details: Seats: 5\nEnd.',
    },
  ])('$id', ({ html, expected }) => {
    expect(htmlToText(html)).toBe(expected);
  });
});
