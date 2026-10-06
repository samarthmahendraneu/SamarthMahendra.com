"""Incoming-call notes that survive a caller hanging up, or the service dying.

Luma saves what a caller has said after every answer (`update`), not once at
the end, so a caller who cuts off mid-sentence loses at most their last answer.
Each draft lives in Redis, keyed by the call, and the call is listed in a
sorted set by when it was last updated.

A draft is posted exactly once, by whoever removes the call from that set
(`take`): the tool when Luma marks the intake complete, the call's own clean-up
when it hangs up, or, if the process died before either, the sweeper
(`stale`) that runs in every copy of the voice service and picks up drafts
whose call is no longer live.
"""

import json
import time

DRAFT_KEY = "intake:draft:"
OPEN_KEY = "intake:open"
DRAFT_TTL = 2 * 86400


class IntakeDrafts:
    def __init__(self, redis):
        self.redis = redis

    def update(self, call_sid, fields, call=None):
        """Merge answers into the call's draft. An empty value never erases one
        already given; a new value corrects it. Returns the merged fields."""
        key = DRAFT_KEY + call_sid
        raw = self.redis.get(key)
        draft = json.loads(raw) if raw else {"call_sid": call_sid, "fields": {}, "call": {}}
        for name, value in fields.items():
            if isinstance(value, str) and value.strip():
                draft["fields"][name] = value.strip()
        if call:
            draft["call"].update({k: v for k, v in call.items() if v is not None})
        draft["updated"] = time.time()
        self.redis.setex(key, DRAFT_TTL, json.dumps(draft))
        self.redis.zadd(OPEN_KEY, {call_sid: draft["updated"]})
        return dict(draft["fields"])

    def take(self, call_sid):
        """Claim a call's draft for posting; None if there's none or someone
        else already claimed it."""
        if not self.redis.zrem(OPEN_KEY, call_sid):
            return None
        raw = self.redis.get(DRAFT_KEY + call_sid)
        self.redis.delete(DRAFT_KEY + call_sid)
        return json.loads(raw) if raw else None

    def discard(self, call_sid):
        """Drop a draft whose contents were already sent another way."""
        self.redis.zrem(OPEN_KEY, call_sid)
        self.redis.delete(DRAFT_KEY + call_sid)

    def stale(self, idle_seconds, now=None):
        """Calls whose draft hasn't changed for `idle_seconds`."""
        cutoff = (now or time.time()) - idle_seconds
        return [s.decode() if isinstance(s, bytes) else s
                for s in self.redis.zrangebyscore(OPEN_KEY, 0, cutoff)]
