// src/utils/boundedHtml.js  (claude-connector 13.82.0)
// ---------------------------------------------------------------------------
// HTML from strangers (web pages, and email), parsed without letting it stop
// this service.
//
// The time a parser takes grows with the square of how deeply a page is nested.
// A page of 50,000 nested boxes is a quarter of a megabyte; reading it took 21
// seconds, during which nothing else here was answered, and an email could hold
// one. A real page is some tens of levels deep, and a browser itself stops at
// 512. So does this: a page past that, or one that grows out of all proportion
// to its size, is read again with nothing but its text, links and images.
// ---------------------------------------------------------------------------

import * as cheerio from 'cheerio';
import { adapter } from 'parse5-htmlparser2-tree-adapter';

export const MAX_DEPTH = 512;
/** Building a page may take this long. A real one of 8 MB takes about two seconds. */
const MAX_MS = 6000;

class TooMuch extends Error {}

/** The usual tree builder, which gives up instead of going on for ever. The limits hold until done() is called: cheerio keeps the builder for later changes to the page. */
function guarded( chars ) {
  const until = Date.now() + MAX_MS;
  const most = Math.ceil( chars / 2 ) + 10_000;
  let made = 0;
  let open = 0;
  let on = true;
  const place = ( parent, node ) => {
    if ( ! on || ! node.children ) return;
    let depth = 0;
    for ( let p = parent; p; p = p.parent ) if ( ++ depth > MAX_DEPTH ) throw new TooMuch( 'depth' );
  };
  return { done() { on = false; }, builder: {
    ...adapter,
    createElement( ...a ) {
      made += 1;
      if ( on && ( made > most || ( made % 256 === 0 && Date.now() > until ) ) ) throw new TooMuch( 'size' );
      return adapter.createElement( ...a );
    },
    appendChild( parent, node ) { place( parent, node ); adapter.appendChild( parent, node ); },
    insertBefore( parent, node, next ) { place( parent, node ); adapter.insertBefore( parent, node, next ); },
    // The parser's own list of what is open, which badly nested markup can make longer than the page is deep.
    onItemPush() { if ( on && ++ open > 2 * MAX_DEPTH ) throw new TooMuch( 'open' ); },
    onItemPop() { if ( open ) open -= 1; },
  } };
}

const LINE = /^\/?(?:address|article|aside|blockquote|br|center|d[dlt]|div|fieldset|figure|footer|form|h[1-6r]|header|li|main|nav|[ou]l|p|pre|section|t[dhr]|table)$/;
const attribute = ( tag, name ) => { const m = new RegExp( `[\\s"']${ name }\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i' ).exec( tag.slice( 0, 8000 ) ); return m ? m[ 1 ] ?? m[ 2 ] ?? m[ 3 ] ?? '' : ''; };
const quoted = ( v ) => v.replace( /"/g, '&quot;' );

/** The text, links and images of a page with every other tag taken out, in one pass over it. */
export function flattenHtml( html ) {
  const s = String( html );
  const out = [];
  const lower = s.toLowerCase();
  let i = 0;
  while ( i < s.length ) {
    const lt = s.indexOf( '<', i );
    if ( lt < 0 ) { out.push( s.slice( i ) ); break; }
    out.push( s.slice( i, lt ) );
    if ( s.startsWith( '<!--', lt ) ) { const e = s.indexOf( '-->', lt + 4 ); if ( e < 0 ) break; i = e + 3; continue; }
    if ( ! /[a-z/!?]/i.test( s[ lt + 1 ] || '' ) ) { out.push( '&lt;' ); i = lt + 1; continue; }
    const gt = s.indexOf( '>', lt );
    if ( gt < 0 ) break;
    const tag = s.slice( lt + 1, gt );
    const name = ( /^\/?[a-z][a-z0-9]*/i.exec( tag )?.[ 0 ] || '' ).toLowerCase();
    i = gt + 1;
    if ( name === 'script' || name === 'style' ) { const e = lower.indexOf( `</${ name }`, i ); if ( e < 0 ) break; i = e; continue; }
    if ( name === 'title' || name === '/title' || name === '/a' ) out.push( `<${ name }>` );
    else if ( name === 'a' ) out.push( `<a href="${ quoted( attribute( tag, 'href' ) ) }">` );
    else if ( name === 'img' ) out.push( `<img alt="${ quoted( attribute( tag, 'alt' ) ) }" src="${ quoted( attribute( tag, 'src' ) ) }">` );
    else if ( LINE.test( name ) ) out.push( '<br>' );
  }
  return out.join( '' );
}

/**
 * cheerio.load() for HTML that came from outside.
 *
 * @param {string} html
 * @param {{ scriptingEnabled?: boolean }} [options]
 * @returns {{ $: import('cheerio').CheerioAPI, flattened: boolean }}  flattened: it was past the limits, and only its text, links and images are in the tree
 */
export function loadHtml( html, options = {} ) {
  const s = String( html ?? '' );
  const guard = guarded( s.length );
  try {
    const $ = cheerio.load( s, { ...options, treeAdapter: guard.builder } );
    guard.done();
    return { $, flattened: false };
  } catch ( err ) {
    if ( ! ( err instanceof TooMuch ) ) throw err;
    return { $: cheerio.load( flattenHtml( s ), options ), flattened: true };
  }
}

/**
 * Reads the text of many elements of one page. Each holds the text of all
 * inside it, so a thousand links in one box are a thousand copies of the box:
 * past twenty times the page (and a megabyte) the answer is ''.
 *
 * @param {number} chars  the size of the page
 * @returns {(node: import('cheerio').Cheerio<any>) => string}
 */
export function textReader( chars ) {
  let left = 20 * chars + 1_000_000;
  return ( node ) => { if ( left <= 0 ) return ''; const t = node.text(); left -= t.length; return t; };
}

const isElement = ( n ) => n.type === 'tag' || n.type === 'script' || n.type === 'style';

/**
 * The text under some nodes in one pass, without changing the page: a line
 * break is a new line, and so are the start and end of each block. Taking the
 * unwanted elements out one at a time, and putting text in their place, took
 * time that grew with the square of how many there were.
 *
 * @param {object[]} roots
 * @param {{ skip: Set<object>, blocks: Set<string>, edge?: string }} how  skip: elements to leave out with all inside them; blocks: names of block elements; edge: what a block begins and ends with, a new line if not said
 */
export function textInOnePass( roots, { skip, blocks, edge = '\n' } ) {
  const out = [];
  const stack = [ ...roots ].reverse();
  while ( stack.length ) {
    const n = stack.pop();
    if ( typeof n === 'string' ) { out.push( n ); continue; }
    if ( n.type === 'text' ) { out.push( n.data ); continue; }
    if ( skip.has( n ) || n.type === 'script' || n.type === 'style' || ! n.children ) continue;
    if ( n.name === 'br' ) { out.push( '\n' ); continue; }
    const block = blocks.has( n.name );
    if ( block ) { out.push( edge ); stack.push( edge ); }
    for ( let i = n.children.length - 1; i >= 0; i -- ) stack.push( n.children[ i ] );
  }
  return out.join( '' );
}

/** Take some elements out of a page and turn each line break into a new line, going through each parent once. */
export function cutAndBreak( $, selector ) {
  const gone = new Set( $( selector ).toArray() );
  const parents = new Set( [ ...gone, ...$( 'br' ).toArray() ].map( ( n ) => n.parent ).filter( Boolean ) );
  for ( const parent of parents ) {
    const kids = [];
    for ( const n of parent.children ) {
      if ( gone.has( n ) ) { n.parent = n.prev = n.next = null; continue; }
      const kid = isElement( n ) && n.name === 'br' ? adapter.createTextNode( '\n' ) : n;
      kid.parent = parent;
      kids.push( kid );
    }
    kids.forEach( ( n, i ) => { n.prev = kids[ i - 1 ] ?? null; n.next = kids[ i + 1 ] ?? null; } );
    parent.children = kids;
  }
}
