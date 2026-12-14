#!/usr/bin/env node
/**
 * scripts/wo-2026-12-14-05-compile-caller-search.mjs   (claude-connector v13.66.0)
 *
 * WORK-ORDER-2026-12-14-05 R11 and C7: a derived search for every caller of
 * compileSkill, and of the access rule, in the connector, so "which callers
 * pass no access level" is read from the code rather than from a list.
 * Read only.
 *
 * Over src/ and scripts/ (tests excluded), comments removed:
 *   compile_calls   every compileSkill( call (the definition excluded), its
 *                   arguments, whether the fifth (the access level) is passed,
 *                   and the function it sits in;
 *   entry_points    for each function holding a compile call, and for the two
 *                   explicit-load handlers, every place it is called from,
 *                   with whether that call passes the tool-call context;
 *   access_rule     every call of filterModuleAccess, moduleAccessDecision and
 *                   explicitLoadAccessLevel;
 *   module_readers  every function that reads a module file (resolveModulePath
 *                   or a modules/ path) and is reached by a tool, so a third
 *                   loader cannot go unseen.
 *
 *   node scripts/wo-2026-12-14-05-compile-caller-search.mjs [--root <dir>] [--json <out.json>]
 *
 * Exit 0 with the report; 2 on a usage error. The comment stripper is the one
 * Gateway 2.435.0 ships in scripts/wo-2026-12-14-04-cache-key-search.mjs (a
 * separate package; copied, not imported).
 */

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = join( dirname( fileURLToPath( import.meta.url ) ), '..' );

/**
 * Replace every comment with spaces, keeping newlines, strings, template
 * literals and regular expression literals intact, so offsets and line numbers
 * survive.
 *
 * @param {string} src
 * @returns {string}
 */
export function stripComments( src ) {
  const out = src.split( '' );
  const blank = ( from, to ) => { for ( let k = from; k < to; k++ ) if ( out[ k ] !== '\n' ) out[ k ] = ' '; };
  const templateDepth = [];
  let i = 0;
  let prevSignificant = '';
  const regexCanStart = () => prevSignificant === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test( prevSignificant )
    || /\b(return|typeof|case|in|of|delete|void|throw|new|yield|await)$/.test( src.slice( Math.max( 0, i - 8 ), i ).trimEnd() );
  while ( i < src.length ) {
    const c = src[ i ];
    const n = src[ i + 1 ];
    if ( c === '/' && n === '/' ) {
      const end = src.indexOf( '\n', i );
      const stop = end === -1 ? src.length : end;
      blank( i, stop ); i = stop; continue;
    }
    if ( c === '/' && n === '*' ) {
      const end = src.indexOf( '*/', i + 2 );
      const stop = end === -1 ? src.length : end + 2;
      blank( i, stop ); i = stop; continue;
    }
    if ( c === '\'' || c === '"' ) {
      let j = i + 1;
      while ( j < src.length && src[ j ] !== c && src[ j ] !== '\n' ) j += src[ j ] === '\\' ? 2 : 1;
      i = j + 1; prevSignificant = c; continue;
    }
    if ( c === '`' ) {
      let j = i + 1;
      while ( j < src.length && src[ j ] !== '`' ) {
        if ( src[ j ] === '\\' ) { j += 2; continue; }
        if ( src[ j ] === '$' && src[ j + 1 ] === '{' ) { templateDepth.push( 0 ); j += 2; break; }
        j++;
      }
      if ( templateDepth.length && src[ j - 1 ] === '{' && src[ j - 2 ] === '$' ) { i = j; prevSignificant = '{'; continue; }
      i = j + 1; prevSignificant = '`'; continue;
    }
    if ( templateDepth.length ) {
      if ( c === '{' ) templateDepth[ templateDepth.length - 1 ] += 1;
      if ( c === '}' ) {
        if ( templateDepth[ templateDepth.length - 1 ] === 0 ) {
          templateDepth.pop();
          // Resume the template literal after its ${ } expression.
          let j = i + 1;
          while ( j < src.length && src[ j ] !== '`' ) {
            if ( src[ j ] === '\\' ) { j += 2; continue; }
            if ( src[ j ] === '$' && src[ j + 1 ] === '{' ) { templateDepth.push( 0 ); j += 2; break; }
            j++;
          }
          if ( templateDepth.length && src[ j - 1 ] === '{' && src[ j - 2 ] === '$' ) { i = j; prevSignificant = '{'; continue; }
          i = j + 1; prevSignificant = '`'; continue;
        }
        templateDepth[ templateDepth.length - 1 ] -= 1;
      }
    }
    if ( c === '/' && regexCanStart() ) {
      let j = i + 1;
      let inClass = false;
      while ( j < src.length && src[ j ] !== '\n' ) {
        if ( src[ j ] === '\\' ) { j += 2; continue; }
        if ( src[ j ] === '[' ) inClass = true;
        else if ( src[ j ] === ']' ) inClass = false;
        else if ( src[ j ] === '/' && ! inClass ) break;
        j++;
      }
      if ( src[ j ] === '/' ) {
        j++;
        while ( /[a-z]/i.test( src[ j ] || '' ) ) j++;
        i = j; prevSignificant = '/'; continue;
      }
    }
    if ( ! /\s/.test( c ) ) prevSignificant = c;
    i++;
  }
  return out.join( '' );
}

/**
 * The text of the call's first argument, from the offset just after "(".
 *
 * @param {string} code
 * @param {number} from
 * @returns {string}
 */
export function firstArgument( code, from ) {
  let depth = 0;
  let quote = null;
  let tmpl = 0;
  for ( let j = from; j < code.length; j++ ) {
    const c = code[ j ];
    if ( quote ) {
      if ( c === '\\' ) { j++; continue; }
      if ( c === quote ) quote = null;
      continue;
    }
    if ( c === '`' ) { tmpl = tmpl ? 0 : 1; continue; }
    if ( tmpl ) continue;
    if ( c === '\'' || c === '"' ) { quote = c; continue; }
    if ( c === '(' || c === '[' || c === '{' ) depth++;
    else if ( c === ')' || c === ']' || c === '}' ) {
      if ( depth === 0 ) return code.slice( from, j ).trim();
      depth--;
    } else if ( c === ',' && depth === 0 ) return code.slice( from, j ).trim();
  }
  return code.slice( from ).trim();
}

const lineOf = ( code, offset ) => code.slice( 0, offset ).split( '\n' ).length;

/**
 * Replace the contents of every string and template literal with spaces,
 * keeping the quotes, newlines and offsets, so a call spelled inside a string
 * (a mutation's text, a log message) is not taken for a call. Run on
 * comment-free code.
 *
 * @param {string} code
 * @returns {string}
 */
export function blankStrings( code ) {
  const out = code.split( '' );
  let i = 0;
  while ( i < code.length ) {
    const q = code[ i ];
    if ( q === '\'' || q === '"' || q === '`' ) {
      let j = i + 1;
      while ( j < code.length && code[ j ] !== q ) {
        if ( q !== '`' && code[ j ] === '\n' ) break;
        if ( code[ j ] === '\\' ) { out[ j ] = ' '; if ( j + 1 < code.length && code[ j + 1 ] !== '\n' ) out[ j + 1 ] = ' '; j += 2; continue; }
        if ( code[ j ] !== '\n' ) out[ j ] = ' ';
        j++;
      }
      i = j + 1;
      continue;
    }
    i++;
  }
  return out.join( '' );
}
const squash = ( s, n = 200 ) => s.replace( /\s+/g, ' ' ).trim().slice( 0, n );

/**
 * The top-level arguments of a call, from the offset just after "(".
 *
 * @param {string} code
 * @param {number} from
 * @returns {string[]}
 */
export function callArguments( code, from ) {
  const args = [];
  let depth = 0;
  let quote = null;
  let start = from;
  for ( let j = from; j < code.length; j++ ) {
    const c = code[ j ];
    if ( quote ) {
      if ( c === '\\' ) { j++; continue; }
      if ( c === quote ) quote = null;
      continue;
    }
    if ( c === '\'' || c === '"' || c === '`' ) { quote = c; continue; }
    if ( c === '(' || c === '[' || c === '{' ) depth++;
    else if ( c === ')' || c === ']' || c === '}' ) {
      if ( depth === 0 ) {
        const last = code.slice( start, j ).trim();
        if ( last ) args.push( last );
        return args;
      }
      depth--;
    } else if ( c === ',' && depth === 0 ) {
      args.push( code.slice( start, j ).trim() );
      start = j + 1;
    }
  }
  return args;
}

/**
 * The name of the function whose body holds `offset`: the nearest preceding
 * `function NAME(` declaration.
 *
 * @param {string} code
 * @param {number} offset
 * @returns {string|null}
 */
export function enclosingFunction( code, offset ) {
  const before = code.slice( 0, offset );
  const all = [ ...before.matchAll( /\b(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g ) ];
  return all.length ? all[ all.length - 1 ][ 1 ] : null;
}

/**
 * Every source file under src/ and scripts/, tests excluded.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function sourceFiles( root ) {
  const files = [];
  const walk = ( dir ) => {
    for ( const name of readdirSync( dir ) ) {
      if ( name === 'node_modules' || name === 'tests' || name.startsWith( '.' ) ) continue;
      const full = join( dir, name );
      if ( statSync( full ).isDirectory() ) walk( full );
      else if ( /\.(js|mjs|cjs)$/.test( name ) ) files.push( full );
    }
  };
  for ( const d of [ 'src', 'scripts' ] ) if ( existsSync( join( root, d ) ) ) walk( join( root, d ) );
  return files.sort();
}

const EXPLICIT_LOADERS = Object.freeze( [ 'handleSkillLoadSpecialist', 'handleSkillRecompile' ] );
const ACCESS_RULE = Object.freeze( [ 'filterModuleAccess', 'moduleAccessDecision', 'explicitLoadAccessLevel' ] );

/**
 * Run the search.
 *
 * @param {string} root
 * @returns {object}
 */
export function searchCompileCallers( root ) {
  const parsed = sourceFiles( root ).map( ( f ) => ( { file: relative( root, f ), code: blankStrings( stripComments( readFileSync( f, 'utf8' ) ) ) } ) );

  const compileCalls = [];
  for ( const { file, code } of parsed ) {
    for ( const m of code.matchAll( /(?<![\w$.])compileSkill\s*\(/g ) ) {
      const before = code.slice( Math.max( 0, m.index - 20 ), m.index );
      if ( /function\s+$/.test( before ) ) continue;
      const args = callArguments( code, m.index + m[ 0 ].length );
      compileCalls.push( {
        file, line: lineOf( code, m.index ), in_function: enclosingFunction( code, m.index ),
        arguments: args.map( ( a ) => squash( a, 80 ) ), passes_access_level: args.length >= 5,
        access_argument: args.length >= 5 ? squash( args[ 4 ], 80 ) : null,
      } );
    }
  }

  const entryNames = [ ...new Set( [ ...compileCalls.map( ( c ) => c.in_function ).filter( Boolean ), ...EXPLICIT_LOADERS ] ) ];
  const entryPoints = [];
  for ( const name of entryNames ) {
    const callers = [];
    for ( const { file, code } of parsed ) {
      for ( const m of code.matchAll( new RegExp( `(?<![\\w$.])${ name }\\s*\\(`, 'g' ) ) ) {
        const before = code.slice( Math.max( 0, m.index - 20 ), m.index );
        if ( /function\s+$/.test( before ) ) continue;
        const args = callArguments( code, m.index + m[ 0 ].length );
        callers.push( { file, line: lineOf( code, m.index ), in_function: enclosingFunction( code, m.index ),
          arguments: args.map( ( a ) => squash( a, 60 ) ), passes_context: args.length >= 2 && /context/.test( args[ 1 ] ) } );
      }
    }
    entryPoints.push( { function: name, callers } );
  }

  const accessRule = [];
  for ( const { file, code } of parsed ) {
    for ( const m of code.matchAll( new RegExp( `(?<![\\w$.])(${ ACCESS_RULE.join( '|' ) })\\s*\\(`, 'g' ) ) ) {
      const before = code.slice( Math.max( 0, m.index - 20 ), m.index );
      if ( /function\s+$/.test( before ) ) continue;
      accessRule.push( { file, line: lineOf( code, m.index ), call: m[ 1 ], in_function: enclosingFunction( code, m.index ) } );
    }
  }

  // Functions that read a module file: resolveModulePath(...) or avaDir + <x>.path.
  const moduleReaders = [];
  for ( const { file, code } of parsed ) {
    const seen = new Set();
    for ( const m of code.matchAll( /resolveModulePath\s*\(|avaDir\s*\+\s*[A-Za-z_$][\w$.]*\.path\b/g ) ) {
      const fn = enclosingFunction( code, m.index );
      const key = `${ fn }`;
      if ( seen.has( key ) ) continue;
      seen.add( key );
      moduleReaders.push( { file, line: lineOf( code, m.index ), in_function: fn, applies_access_rule: !! fn && accessRule.some( ( a ) => a.file === file && a.in_function === fn ) } );
    }
  }

  return {
    root,
    files: parsed.length,
    compile_calls: compileCalls,
    entry_points: entryPoints,
    access_rule: accessRule,
    module_readers: moduleReaders,
    summary: {
      compile_calls: compileCalls.length,
      compile_calls_without_access_level: compileCalls.filter( ( c ) => ! c.passes_access_level ).length,
      explicit_loader_callers_without_context: entryPoints.filter( ( e ) => EXPLICIT_LOADERS.includes( e.function ) )
        .flatMap( ( e ) => e.callers ).filter( ( c ) => ! c.passes_context ).length,
      module_readers: moduleReaders.length,
      module_readers_without_access_rule: moduleReaders.filter( ( r ) => ! r.applies_access_rule ).length,
    },
  };
}

function printReport( r ) {
  console.log( `R11 compile-caller search over ${ r.files } source files under ${ r.root }` );
  console.log( JSON.stringify( r.summary ) );
  console.log( '\ncompileSkill calls:' );
  for ( const c of r.compile_calls ) console.log( `  ${ c.file }:${ c.line } in ${ c.in_function }: access level ${ c.passes_access_level ? c.access_argument : 'NOT PASSED' }` );
  console.log( '\nEntry points:' );
  for ( const e of r.entry_points ) {
    console.log( `  ${ e.function }` );
    for ( const c of e.callers ) console.log( `    ${ c.file }:${ c.line } in ${ c.in_function } (${ c.arguments.join( ', ' ) })${ c.passes_context ? '' : '  [no context]' }` );
  }
  console.log( '\nAccess rule calls:' );
  for ( const a of r.access_rule ) console.log( `  ${ a.file }:${ a.line } ${ a.call } in ${ a.in_function }` );
  console.log( '\nFunctions that read a module file:' );
  for ( const x of r.module_readers ) console.log( `  ${ x.file }:${ x.line } ${ x.in_function }${ x.applies_access_rule ? '  (applies the access rule)' : '' }` );
}

const isMain = process.argv[ 1 ] && fileURLToPath( import.meta.url ) === process.argv[ 1 ];
if ( isMain ) {
  const argv = process.argv.slice( 2 );
  let root = DEFAULT_ROOT;
  let out = null;
  for ( let k = 0; k < argv.length; k++ ) {
    if ( argv[ k ] === '--root' && argv[ k + 1 ] ) root = argv[ ++k ];
    else if ( argv[ k ] === '--json' && argv[ k + 1 ] ) out = argv[ ++k ];
    else { console.error( `unknown argument: ${ argv[ k ] }` ); process.exit( 2 ); }
  }
  const report = searchCompileCallers( root );
  printReport( report );
  if ( out ) writeFileSync( out, JSON.stringify( report, null, 2 ) + '\n' );
  process.exit( 0 );
}
