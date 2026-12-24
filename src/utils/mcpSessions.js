/**
 * src/utils/mcpSessions.js   (claude-connector 13.82.0)
 *
 * The open MCP sessions, and the end of the ones nobody uses.
 *
 * A session was kept until its client sent a DELETE, and most never do: each
 * one left a whole server object behind until the next restart. A session is
 * now closed when nothing has used it for a day and no stream of it is open,
 * and the longest unused go first when there are too many.
 */

const HOUR = 3_600_000;
const num = ( v, fallback, min ) => { const n = Number.parseInt( String( v ?? '' ), 10 ); return Number.isFinite( n ) && n >= min ? n : fallback; };

export function createMcpSessions( { env = process.env, now = Date.now, log = () => {} } = {} ) {
  const idleMs = num( env.MCP_SESSION_IDLE_HOURS, 24, 1 ) * HOUR;
  const most = num( env.MCP_SESSION_MAX, 500, 10 );
  const open = new Map();

  function drop( id, why ) {
    const s = open.get( id );
    if ( ! s ) return;
    open.delete( id );
    log( 'info', `Session closed (${ why }): ${ id }` );
    Promise.resolve().then( () => s.transport.close() ).catch( ( err ) => log( 'warn', `Session ${ id } did not close: ${ err.message }` ) );
  }
  function sweep() {
    const t = now();
    for ( const [ id, s ] of [ ...open ] ) if ( ! s.busy && t - s.at > idleMs ) drop( id, 'unused' );
    const idle = [ ...open ].filter( ( [ , s ] ) => ! s.busy ).sort( ( a, b ) => a[ 1 ].at - b[ 1 ].at );
    while ( open.size > most && idle.length ) drop( idle.shift()[ 0 ], 'too many' );
  }
  return {
    get size() { return open.size; },
    add( id, transport ) { open.set( id, { transport, at: now(), busy: 0 } ); sweep(); },
    /** The session's transport, counted as in use until the answer has gone. @returns {object|null} */
    use( id, res ) {
      const s = open.get( id );
      if ( ! s ) return null;
      s.at = now(); s.busy += 1;
      res.once( 'close', () => { s.busy -= 1; s.at = now(); } );
      return s.transport;
    },
    remove( id ) { open.delete( id ); },
    /** Every open one, for the shutdown to close. */
    transports: () => [ ...open.values() ].map( ( s ) => s.transport ),
    sweep,
    start( everyMs = 10 * 60_000 ) { const t = setInterval( sweep, everyMs ); t.unref?.(); return t; },
  };
}
