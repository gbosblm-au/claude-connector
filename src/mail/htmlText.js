// src/mail/htmlText.js  (claude-connector v13.76.0, WORK-ORDER-2026-12-23-01 C2, S3, S4)
// ---------------------------------------------------------------------------
// An HTML body as plain text. The parser builds a tree from a string and has
// no network: nothing in a message is ever requested, so a tracking pixel is
// never loaded. An image is its name and nothing else. A link is its text and
// the domain it points to; the address itself goes no further than Tier 0.
//
// Text a person would not see (display:none, zero size, comments) is left out
// of the body and handed to Tier 0 separately, because hidden text is where an
// instruction to an assistant is likely to be.
// ---------------------------------------------------------------------------

import { loadHtml } from '../utils/boundedHtml.js';
import { linkHost } from './domains.js';

/** Past this an HTML part is cut before it is parsed. */
export const MAX_HTML_CHARS = 1_000_000;

const BLOCK = new Set( [ 'address', 'article', 'aside', 'blockquote', 'center', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tr', 'ul' ] );
const NEVER = new Set( [ 'script', 'style', 'head', 'title', 'template', 'noscript', 'object', 'embed', 'iframe', 'svg', 'math', 'audio', 'video', 'canvas' ] );
const HIDDEN = /display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?![.\d]*[1-9])|(?:^|[;\s])opacity\s*:\s*0(?:\.0+)?\s*(?:;|$)|(?:max-height|max-width)\s*:\s*0(?![.\d]*[1-9])|mso-hide\s*:\s*all/i;

/** An image by its name: the alt text, else the file name of its address, else its content id. Never the address. */
function imageName( el ) {
  const alt = String( el.attribs?.alt || '' ).trim();
  if ( alt ) return alt.slice( 0, 80 );
  const src = String( el.attribs?.src || '' );
  if ( /^cid:/i.test( src ) ) return src.slice( 4, 84 );
  if ( /^data:/i.test( src ) ) return 'embedded';
  const file = src.split( /[?#]/ )[ 0 ].split( '/' ).pop() || '';
  return /^[\w%.-]{1,80}\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test( file ) ? file : 'unnamed';
}

/**
 * @param {string} html
 * @returns {{ text: string, links: Array<{ text: string, host: string|null, scheme: string }>, images: string[], hidden: string }}
 */
export function htmlToText( html ) {
  const { $, flattened } = loadHtml( String( html ?? '' ).slice( 0, MAX_HTML_CHARS ), { scriptingEnabled: false } );
  const links = [];
  const images = [];
  const hidden = [];
  // Kept as pieces and the last character of them. Asking a growing string how it ends, once for each paragraph, took time that
  // grew with the square of the message (v13.82.0).
  const parts = [];
  let last = '';
  const add = ( s ) => { if ( s ) { parts.push( s ); last = s[ s.length - 1 ]; } };
  const breakLine = () => { if ( last && last !== '\n' ) add( '\n' ); };

  // An explicit stack: a message nested thousands deep must not be able to overflow the call stack.
  const stack = $.root().contents().toArray().reverse().map( ( node ) => ( { node, hide: false } ) );
  const open = [];
  while ( stack.length ) {
    const item = stack.pop();
    if ( item.close ) { item.close(); continue; }
    const { node, hide } = item;
    if ( node.type === 'comment' ) { if ( hidden.length < 200 ) hidden.push( String( node.data || '' ).slice( 0, 2000 ) ); continue; }
    if ( node.type === 'text' ) {
      const t = String( node.data || '' ).replace( /[\s\u00a0]+/g, ' ' );
      if ( hide ) { if ( t.trim() && hidden.length < 200 ) hidden.push( t.slice( 0, 2000 ) ); continue; }
      add( ! last || /\s/.test( last ) ? t.replace( /^ /, '' ) : t );
      if ( open.length ) open[ open.length - 1 ].text += t;
      continue;
    }
    if ( node.type === 'root' || node.type === 'tag' || node.type === 'script' || node.type === 'style' ) {
      const name = String( node.name || '' ).toLowerCase();
      if ( NEVER.has( name ) ) continue;
      const attribs = node.attribs || {};
      const hideNow = hide || 'hidden' in attribs || HIDDEN.test( String( attribs.style || '' ) );
      if ( name === 'br' ) { if ( ! hideNow ) add( '\n' ); continue; }
      if ( name === 'img' ) {
        const label = imageName( node );
        if ( images.length < 50 ) images.push( label );
        const size = [ attribs.width, attribs.height ].map( ( v ) => parseInt( v, 10 ) );
        if ( ! hideNow && ! size.some( ( n ) => n <= 2 ) ) add( `[image: ${ label }]` );
        continue;
      }
      if ( name === 'td' || name === 'th' ) { if ( ! hideNow && last && ! /\s/.test( last ) ) add( ' ' ); }
      const block = BLOCK.has( name );
      if ( block && ! hideNow ) { breakLine(); if ( name === 'li' ) add( '- ' ); }
      if ( block && ! hideNow ) stack.push( { close: breakLine } );
      if ( name === 'a' && attribs.href && ! hideNow ) {
        const link = { text: '', ...linkHost( attribs.href ) };
        open.push( link );
        stack.push( { close: () => {
          open.splice( open.indexOf( link ), 1 );
          link.text = link.text.replace( /\s+/g, ' ' ).trim().slice( 0, 200 );
          if ( ! link.scheme ) return;
          if ( links.length < 300 ) links.push( link );
          if ( link.host ) add( ` [link: ${ link.host }]` );
        } } );
      }
      const kids = node.children || [];
      for ( let i = kids.length - 1; i >= 0; i-- ) stack.push( { node: kids[ i ], hide: hideNow } );
    }
  }
  // v13.82.0: past the limits only the words, links and images are left, so what a person would not have seen cannot be told from
  // the rest. All of it is then judged as hidden as well as read.
  const out = parts.join( '' );
  if ( flattened ) hidden.push( out );
  const text = out.split( '\n' ).map( ( l ) => l.trim() ).join( '\n' ).replace( /\n{3,}/g, '\n\n' ).trim();
  return { text, links, images, hidden: hidden.join( '\n' ).slice( 0, 50_000 ) };
}

const BARE = /\b(?:https?:\/\/|www\.)[^\s<>"'`\])]+/gi;

/** The links written out in a plain-text body. */
export function linksInText( text ) {
  return ( String( text ?? '' ).match( BARE ) || [] ).slice( 0, 300 ).map( ( u ) => ( { text: '', ...linkHost( u ) } ) );
}
