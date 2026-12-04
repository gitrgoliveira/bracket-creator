"""TCP proxy that adds one-way latency, like a slow radio link.

Mode is read from MODE_FILE:
  ok       no delay
  lag:B[:J[:L[:R]]]
           every chunk, each direction, is delivered B + uniform(0, J) seconds
           after it was read, in order (pipelined, so throughput is not
           capped). With probability L a chunk is "lost" and waits one more
           retransmission timeout (2B+J, doubling on each further loss); with
           probability R per chunk the connection is reset.
  down     refuse new connections and cut live ones.
The server connection is opened only when the first client bytes are
delivered, so the server never waits on an open but silent socket (a real
link's handshake carries the same latency).
"""
import queue, random, socket, sys, threading, time

LISTEN = int(sys.argv[1]); TARGET = int(sys.argv[2]); MODE_FILE = sys.argv[3]
live = set(); lock = threading.Lock()


def mode():
    try:
        return open(MODE_FILE).read().strip() or "ok"
    except OSError:
        return "ok"


def params():
    """lag:BASE[:JITTER[:LOSS[:RESET]]] -> (base, jitter, loss, reset)."""
    m = mode()
    if not m.startswith("lag:"):
        return 0.0, 0.0, 0.0, 0.0
    v = [float(x) for x in m.split(":")[1:]] + [0.0, 0.0, 0.0]
    return v[0], v[1], v[2], v[3]


class Reset(Exception):
    pass


def delay():
    """One chunk's one-way delay: the base, plus uniform jitter, plus one
    retransmission timeout (a round trip) for each time the segment is lost.
    Raises Reset when the link drops the connection outright."""
    base, jitter, loss, reset = params()
    if reset and random.random() < reset:
        raise Reset()
    d = base + random.uniform(0, jitter)
    rto = 2 * base + jitter
    while loss and random.random() < loss:
        d += rto
        rto *= 2
    return d


def close(*socks):
    for s in socks:
        if s is None:
            continue
        try:
            s.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            s.close()
        except OSError:
            pass


class Conn:
    def __init__(self, c):
        self.c, self.u = c, None
        self.up_q, self.down_q = queue.Queue(), queue.Queue()
        self.up_ready = threading.Event()
        self.dead = threading.Event()

    def kill(self):
        with lock:
            first = not self.dead.is_set()
            self.dead.set()
            u, self.u = self.u, None
            live.discard(self)
        self.up_ready.set()
        if first:
            self.up_q.put((0.0, b""))
            self.down_q.put((0.0, b""))
        close(self.c, u)

    def reader(self, src_get, q):
        # TCP delivers in order: a chunk never overtakes the one before it.
        last = 0.0
        try:
            src = src_get()
            while not self.dead.is_set():
                d = src.recv(65536)
                last = max(last, time.monotonic() + delay())
                q.put((last, d))
                if not d:
                    return
        except Reset:
            self.kill()
        except OSError:
            q.put((max(last, time.monotonic() + params()[0]), b""))

    def writer(self, q, dst_get, on_first=None):
        first = True
        try:
            while not self.dead.is_set():
                at, d = q.get()
                if self.dead.is_set():
                    break
                wait = at - time.monotonic()
                if wait > 0 and self.dead.wait(wait):
                    break
                if self.dead.is_set() or mode() == "down":
                    break
                if not d:
                    break
                if first and on_first:
                    on_first(); first = False
                dst_get().sendall(d)
        except OSError:
            pass
        self.kill()

    def connect_up(self):
        u = socket.create_connection(("127.0.0.1", TARGET))
        with lock:
            if self.dead.is_set():
                close(u)
                raise OSError("dead")
            self.u = u
            live.add(self)
        self.up_ready.set()

    def run(self):
        def up_sock():
            self.up_ready.wait()
            if self.u is None:
                raise OSError("no upstream")
            return self.u

        threading.Thread(target=self.reader, args=(lambda: self.c, self.up_q), daemon=True).start()
        threading.Thread(target=self.writer, args=(self.up_q, up_sock, self.connect_up), daemon=True).start()
        threading.Thread(target=self.reader, args=(up_sock, self.down_q), daemon=True).start()
        threading.Thread(target=self.writer, args=(self.down_q, lambda: self.c), daemon=True).start()


def watcher():
    last = mode()
    while True:
        time.sleep(0.2)
        m = mode()
        if m == "down" and last != "down":
            with lock:
                conns = list(live)
                live.clear()
            for k in conns:
                k.kill()
        last = m


def main():
    srv = socket.socket(); srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", LISTEN)); srv.listen(256)
    threading.Thread(target=watcher, daemon=True).start()
    while True:
        c, _ = srv.accept()
        if mode() == "down":
            c.close(); continue
        Conn(c).run()


main()
