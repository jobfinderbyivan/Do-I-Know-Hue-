import { describe, expect, it } from 'vitest';
import { decodeEntities, findAll, findFirst, parseHtml, textOf } from './html';

describe('decodeEntities', () => {
  it('decodes numeric, hex and common named references and leaves unknown ones alone', () => {
    expect(decodeEntities('Caf&eacute; &amp; Cr&egrave;me &#39;x&#x27; &lsquo;a&rsquo; &Eacute;')).toBe("Café & Crème 'x' ‘a’ É");
    expect(decodeEntities('&notathing; &#0; &#xD800; plain')).toBe('&notathing; &#0; &#xD800; plain');
  });
});

describe('parseHtml (tolerant scanner)', () => {
  it('builds a tree with attributes in any quoting style and lower-cased names', () => {
    const root = parseHtml(`<DIV Id="a" class='b c' data-x=1 hidden><A HREF="/x?y=1&amp;z=2">link</A></DIV>`);
    const div = findFirst(root, (e) => e.tag === 'div')!;
    expect(div.attrs).toEqual({ id: 'a', class: 'b c', 'data-x': '1', hidden: '' });
    expect(findFirst(root, (e) => e.tag === 'a')!.attrs.href).toBe('/x?y=1&z=2');
  });

  it('does not throw on malformed markup: unclosed tags, stray closers, bare < characters, truncated tags', () => {
    for (const bad of ['<p>one<p>two', '</b>text', '1 < 2 and 3 > 2', '<div class="x', '<a href=', '<!-- never closed', '<![CDATA[x', '<<>>']) {
      expect(() => parseHtml(bad)).not.toThrow();
    }
    expect(textOf(parseHtml('1 < 2 and 3 > 2'))).toBe('1 < 2 and 3 > 2');
  });

  it('closes list items, definition terms and table cells implicitly', () => {
    const root = parseHtml('<ul><li>a<li>b<li>c</ul><dl><dt>K<dd>V<dt>K2<dd>V2</dl><table><tr><td>1<td>2<tr><td>3<td>4</table>');
    expect(findAll(root, (e) => e.tag === 'li').map((e) => textOf(e))).toEqual(['a', 'b', 'c']);
    expect(findAll(root, (e) => e.tag === 'dd').map((e) => textOf(e))).toEqual(['V', 'V2']);
    expect(findAll(root, (e) => e.tag === 'tr')).toHaveLength(2);
    expect(findAll(root, (e) => e.tag === 'td').map((e) => textOf(e))).toEqual(['1', '2', '3', '4']);
  });

  it('treats script and style content as raw text, so markup inside them is not parsed', () => {
    const root = parseHtml('<script>var s = "<div>not a tag</div>";</script><style>a > b {}</style><p>real</p>');
    expect(findAll(root, (e) => e.tag === 'div')).toHaveLength(0);
    expect(textOf(root)).toBe('real');
  });

  it('keeps void elements childless and separates block text with spaces but glues inline text', () => {
    const root = parseHtml('<p>Hex<br>#ff0000</p><dl><dt>Name</dt><dd>Red</dd></dl><p>a<b>b</b>c</p>');
    expect(textOf(root)).toBe('Hex #ff0000 Name Red abc');
  });

  it('ignores comments and doctype', () => {
    expect(textOf(parseHtml('<!doctype html><!-- hidden --><p>shown</p>'))).toBe('shown');
  });
});
