// ============================================================================
// avatarVendors.js — the ONE place a video persona vendor is called
// (owner-directed, 2026-12-02; see avatarCheckins.js for the rules)
//
// `startSession(vendor, { context, greeting })` returns `{ joinUrl, sessionId }`
// or throws with a `code`. It is handed the persona context string and a
// greeting, never a client record: the caller builds both through
// avatarCheckins.personaContext, which takes a first name and a purpose only.
//
// NUANCE (Mia) IS NOT WIRED YET, ON PURPOSE. Its developer docs sit behind the
// account login and its beta excludes healthcare, so the adapter refuses with
// AVATAR_ADAPTER_PENDING rather than guessing an endpoint. When Nuance signs a
// BAA, fill `nuance` in from their docs; nothing else in the app changes.
//
// TAVUS follows its public Conversations API (POST /v2/conversations ->
// conversation_url). Confirm against the live docs before go-live: no request
// from this sandbox has reached Tavus.
// ============================================================================
'use strict';

const fail = (code, message, extra) => Object.assign(new Error(message), { code }, extra || {});

function createVendors({ fetchImpl, env = process.env } = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));

  const adapters = {
    async nuance() {
      throw fail('AVATAR_ADAPTER_PENDING', 'The Mia (Nuance Labs) connection is not built yet. It waits on Nuance signing a BAA.');
    },

    async tavus({ context, greeting }) {
      const key = String(env.TAVUS_API_KEY || '').trim();
      const replica = String(env.TAVUS_REPLICA_ID || '').trim();
      if (!key || !replica) throw fail('AVATAR_NOT_CONFIGURED', 'Tavus needs TAVUS_API_KEY and TAVUS_REPLICA_ID.');
      const body = {
        replica_id: replica,
        conversational_context: context,
        custom_greeting: greeting,
        properties: {
          // A short check-in, by design. The persona is told five minutes;
          // this is the hard stop if a call is left open.
          max_call_duration: 900,
          participant_left_timeout: 60,
          enable_recording: false
        }
      };
      const persona = String(env.TAVUS_PERSONA_ID || '').trim();
      if (persona) body.persona_id = persona;
      const res = await doFetch('https://tavusapi.com/v2/conversations', {
        method: 'POST',
        headers: { 'x-api-key': key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      let data = null;
      try { data = await res.json(); } catch (_) { data = null; }
      // Capacity and rate limits are a normal "not right now", not an error
      // the patient should read as broken. The page offers the phone instead.
      if (res.status === 429 || res.status === 503) throw fail('AVATAR_BUSY', 'The video assistant is busy right now.');
      if (!res.ok || !data || !data.conversation_url) {
        throw fail('AVATAR_VENDOR_ERROR', `Tavus refused the session (${res.status}).`, { status: res.status });
      }
      return { joinUrl: data.conversation_url, sessionId: data.conversation_id || null };
    }
  };

  async function startSession(vendor, args) {
    const fn = adapters[vendor];
    if (!fn) throw fail('AVATAR_UNKNOWN_VENDOR', `No adapter for "${vendor}".`);
    return fn(args || {});
  }
  return { startSession };
}

module.exports = { createVendors };
