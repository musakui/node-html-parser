const { parse, HTMLElement, TextNode, CommentNode } = require('@test/test-target');

const html = `
Leading text


<div>
  <p>Text Content</p>
  Goes Here
</div>
<input name="hello">
<!-- comment -->
<style>
  .abc {
    display: none
  }
</style>
<pre>
  block Text
</pre>
<span>The space between us</span>      <span>is vast</span>
Closing text
`;

// Every node of `html` in document order: its type, its tag name and the source text its range covers.
// These ranges used to be compared with the ones from htmlparser2 (https://astexplorer.net/ shows them).
const expectedNodes = [
  [ TextNode, undefined, '\nLeading text\n\n\n' ],
  [ HTMLElement, 'DIV', '<div>\n  <p>Text Content</p>\n  Goes Here\n</div>' ],
  [ TextNode, undefined, '\n  ' ],
  [ HTMLElement, 'P', '<p>Text Content</p>' ],
  [ TextNode, undefined, 'Text Content' ],
  [ TextNode, undefined, '\n  Goes Here\n' ],
  [ TextNode, undefined, '\n' ],
  [ HTMLElement, 'INPUT', '<input name="hello">' ],
  [ TextNode, undefined, '\n' ],
  [ CommentNode, undefined, '<!-- comment -->' ],
  [ TextNode, undefined, '\n' ],
  [ HTMLElement, 'STYLE', '<style>\n  .abc {\n    display: none\n  }\n</style>' ],
  [ TextNode, undefined, '\n  .abc {\n    display: none\n  }\n' ],
  [ TextNode, undefined, '\n' ],
  [ HTMLElement, 'PRE', '<pre>\n  block Text\n</pre>' ],
  [ TextNode, undefined, '\n  block Text\n' ],
  [ TextNode, undefined, '\n' ],
  [ HTMLElement, 'SPAN', '<span>The space between us</span>' ],
  [ TextNode, undefined, 'The space between us' ],
  [ TextNode, undefined, '      ' ],
  [ HTMLElement, 'SPAN', '<span>is vast</span>' ],
  [ TextNode, undefined, 'is vast' ],
  [ TextNode, undefined, '\nClosing text\n' ],
];

function flatten(nodes) {
  return nodes.flatMap((node) => [ node, ...flatten(node.childNodes) ]);
}

// See: https://github.com/taoqf/node-html-parser/issues/137
describe(`Elements ranges`, function () {
  const ast = parse(html, { comment: true });

  before(() => {
    // Pre-check to make sure configured html is not altered
    ast.childNodes.length.should.be.greaterThan(2);
  });

  describe(`parsed elements created with proper ranges`, () => {
    const nodes = flatten(ast.childNodes);

    it(`has the expected nodes`, () => {
      nodes.length.should.eql(expectedNodes.length);
    });

    expectedNodes.forEach(([ expectedProto, tagName, source ], idx) => {
      it(`${tagName || `<${expectedProto.name}: '${source.slice(0, 8).replace(/\r?\n/g, '\\n')}'>`}`, () => {
        const node = nodes[idx];
        /* Ensure we have the right node mapping */
        Object.getPrototypeOf(node).constructor.should.eql(expectedProto);
        if (tagName) node.tagName.should.eql(tagName);

        // Check range
        html.slice(...node.range).should.eql(source);
      });
    });
  });

  it(`new nodes are created with [ -1, -1 ] range by default`, () => {
    const nodes = [
      new HTMLElement('B', {}, '', null),
      new TextNode('text', null),
      new CommentNode('text', null)
    ];

    for (const node of nodes) node.range.should.eql([ -1, -1 ]);
  });

  describe(`elements without an end tag of their own`, () => {
    // The source text of every element, in document order
    const sources = (source, options) =>
      parse(source, options).querySelectorAll('*').map((el) => source.slice(...el.range));

    it(`end where the start tag that closes them begins`, () => {
      sources('<ul><li>a<li>b</li></ul>').should.eql([ '<ul><li>a<li>b</li></ul>', '<li>a', '<li>b</li>' ]);
      sources('<p>a<div>b</div>').should.eql([ '<p>a', '<div>b</div>' ]);
      sources('<table><tr><td>a<tr><td>b</td></tr></table>').should.eql([
        '<table><tr><td>a<tr><td>b</td></tr></table>', '<tr><td>a', '<td>a', '<tr><td>b</td></tr>', '<td>b</td>'
      ]);
    });

    it(`end where the end tag that closes them begins`, () => {
      sources('<ul><li>a</ul>b').should.eql([ '<ul><li>a</ul>', '<li>a' ]);
      sources('<section><p>a</section>b').should.eql([ '<section><p>a</section>', '<p>a' ]);
      sources('<select><option>a</select>b').should.eql([ '<select><option>a</select>', '<option>a' ]);
    });

    it(`end at the end of the input`, () => {
      sources('<div><p>a').should.eql([ '<div><p>a' ]);
      sources('<div><p>a', { parseNoneClosedTags: true }).should.eql([ '<div><p>a', '<p>a' ]);
      sources('a<textarea>b').should.eql([ '<textarea>b' ]);
    });

    it(`end where the tag that closes them begins with fixNestedATags and closeAllByClosing`, () => {
      sources('<a><b>x<a>y</a>', { fixNestedATags: true }).should.eql([ '<a><b>x', '<b>x', '<a>y</a>' ]);
      sources('<div><b><i>x</div>y', { closeAllByClosing: true }).should.eql([ '<div><b><i>x</div>', '<b><i>x', '<i>x' ]);
    });
  });
});