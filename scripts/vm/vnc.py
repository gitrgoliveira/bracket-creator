# Host-side keys and mouse for a QEMU machine through its VNC unix socket (RFB 3.8,
# no auth, shared connection so another viewer stays connected).
# Usage:
#   vnc.py <sock> keys <combo> [<combo> ...]    e.g. keys alt+y   or   keys left return
#   vnc.py <sock> click <x> <y>                 left click at screen pixel x,y (rclick: right, dclick: double)
#   vnc.py <sock> type '<text>'                 types plain ASCII text
import socket, struct, sys, time

KEYSYMS = {"return": 0xff0d, "enter": 0xff0d, "tab": 0xff09, "esc": 0xff1b, "left": 0xff51,
           "up": 0xff52, "right": 0xff53, "down": 0xff54, "alt": 0xffe9, "ctrl": 0xffe3,
           "shift": 0xffe1, "win": 0xffeb, "space": 0x20, "backspace": 0xff08, "f4": 0xffc1}

def recvn(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise EOFError("vnc closed")
        b += c
    return b

def connect(path):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(10)
    s.connect(path)
    recvn(s, 12)
    s.sendall(b"RFB 003.008\n")
    n = recvn(s, 1)[0]
    types = recvn(s, n)
    if 1 not in types:
        raise RuntimeError("no 'None' security type offered: %r" % types)
    s.sendall(b"\x01")
    if struct.unpack(">I", recvn(s, 4))[0] != 0:
        raise RuntimeError("security handshake failed")
    s.sendall(b"\x01")  # ClientInit, shared
    w, h = struct.unpack(">HH", recvn(s, 4))
    recvn(s, 16)
    recvn(s, struct.unpack(">I", recvn(s, 4))[0])
    # QEMU applies pointer positions only after the client has announced its encodings and
    # asked for a frame (measured 2026-12-05: without these, clicks land wherever the pointer was).
    encs = [0, -257]  # raw, pointer type change
    s.sendall(struct.pack(">BxH", 2, len(encs)) + b"".join(struct.pack(">i", e) for e in encs))
    s.sendall(struct.pack(">BBHHHH", 3, 1, 0, 0, w, h))
    time.sleep(0.3)
    return s, w, h

def key(s, sym, down):
    s.sendall(struct.pack(">BBxxI", 4, 1 if down else 0, sym))

def sym_of(k):
    return KEYSYMS.get(k.lower(), ord(k) if len(k) == 1 else None)

def combo(s, c):
    syms = [sym_of(k) for k in c.split("+")]
    if None in syms:
        raise SystemExit("unknown key in %r" % c)
    for k in syms:
        key(s, k, True); time.sleep(0.05)
    for k in reversed(syms):
        key(s, k, False); time.sleep(0.05)

def click(s, x, y):
    for mask in (0, 1, 0):
        s.sendall(struct.pack(">BBHH", 5, mask, x, y)); time.sleep(0.08)

if __name__ == "__main__":
    s, w, h = connect(sys.argv[1])
    op = sys.argv[2]
    if op == "keys":
        for c in sys.argv[3:]:
            combo(s, c); time.sleep(0.2)
    elif op == "click":
        click(s, int(sys.argv[3]), int(sys.argv[4]))
    elif op == "rclick":
        for mask in (0, 4, 0):
            s.sendall(struct.pack(">BBHH", 5, mask, int(sys.argv[3]), int(sys.argv[4]))); time.sleep(0.08)
    elif op == "dclick":
        click(s, int(sys.argv[3]), int(sys.argv[4])); click(s, int(sys.argv[3]), int(sys.argv[4]))
    elif op == "type":
        # QEMU does not add Shift for a shifted keysym, so press it here (US layout in the guest).
        shifted = dict(zip('~!@#$%^&*()_+{}|:"<>?', "`1234567890-=[]\\;',./"))
        for ch in sys.argv[3]:
            # an upper-case letter keeps its own keysym: QEMU drops Shift for a lower-case one
            base = shifted.get(ch, ch if ch.isupper() else None)
            if base is not None:
                key(s, KEYSYMS["shift"], True); time.sleep(0.02)
                key(s, ord(base), True); key(s, ord(base), False)
                key(s, KEYSYMS["shift"], False)
            else:
                key(s, ord(ch), True); key(s, ord(ch), False)
            time.sleep(0.02)
    print("ok %dx%d" % (w, h))
    time.sleep(0.3)
    s.close()
