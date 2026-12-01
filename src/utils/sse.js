/**
 * Server-Sent Events (SSE) hub for real-time agent & tool execution telemetry.
 * Buffers recent events per session so newly connected clients immediately catch up.
 */
class ResearchEventBus {
  constructor() {
    this.clients = new Map(); // sessionId -> Set<res>
    this.buffers = new Map(); // sessionId -> Array<event>
  }

  subscribe(sessionId, res) {
    if (!this.clients.has(sessionId)) {
      this.clients.set(sessionId, new Set());
    }
    const set = this.clients.get(sessionId);
    set.add(res);

    // Replay buffered events for this session
    const buffered = this.buffers.get(sessionId) || [];
    for (const evt of buffered) {
      this.writeEvent(res, evt);
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': heartbeat\n\n');
      }
    }, 15000);

    return () => {
      clearInterval(heartbeat);
      set.delete(res);
      if (set.size === 0) {
        this.clients.delete(sessionId);
      }
    };
  }

  emit(sessionId, eventType, payload) {
    const event = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      type: eventType,
      timestamp: new Date().toISOString(),
      data: payload,
    };

    if (!this.buffers.has(sessionId)) {
      this.buffers.set(sessionId, []);
    }
    const buf = this.buffers.get(sessionId);
    buf.push(event);
    if (buf.length > 200) {
      buf.shift();
    }

    const listeners = this.clients.get(sessionId);
    if (listeners) {
      for (const res of listeners) {
        this.writeEvent(res, event);
      }
    }
    return event;
  }

  writeEvent(res, event) {
    if (res.writableEnded) return;
    res.write(`id: ${event.id}\n`);
    res.write(`event: ${event.type}\n`);
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  clearBuffer(sessionId) {
    this.buffers.delete(sessionId);
  }
}

export const researchEventBus = new ResearchEventBus();

