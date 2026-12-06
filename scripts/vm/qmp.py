# Host-side control of a QEMU machine through its QMP socket.
# Usage:
#   qmp.py <sock> screendump <out.ppm>
#   qmp.py <sock> keys <key> [<key> ...]        e.g. keys alt-y   or   keys left ret
#   qmp.py <sock> click <x> <y> <width> <height>  absolute click at screen pixel x,y
#   qmp.py <sock> raw '<json command>'
import json, socket, sys, time

def connect(path):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.connect(path)
    f = s.makefile("rw")
    json.loads(f.readline())  # greeting
    cmd(f, {"execute": "qmp_capabilities"})
    return f

def cmd(f, c):
    f.write(json.dumps(c) + "\n"); f.flush()
    while True:
        m = json.loads(f.readline())
        if "event" in m:
            continue
        return m

def keys(f, combo):
    # "alt-y" presses alt and y together; "ret" a single key
    parts = combo.split("-")
    return cmd(f, {"execute": "send-key", "arguments": {"keys": [{"type": "qcode", "data": p} for p in parts]}})

def click(f, x, y, w, h):
    # absolute pointer events use a 0..32767 range on each axis
    ax, ay = int(x * 32767 / w), int(y * 32767 / h)
    ev = lambda down: [{"type": "btn", "data": {"down": down, "button": "left"}}]
    cmd(f, {"execute": "input-send-event", "arguments": {"events": [
        {"type": "abs", "data": {"axis": "x", "value": ax}},
        {"type": "abs", "data": {"axis": "y", "value": ay}}]}})
    time.sleep(0.05)
    cmd(f, {"execute": "input-send-event", "arguments": {"events": ev(True)}})
    time.sleep(0.05)
    return cmd(f, {"execute": "input-send-event", "arguments": {"events": ev(False)}})

if __name__ == "__main__":
    f = connect(sys.argv[1])
    op = sys.argv[2]
    if op == "screendump":
        print(cmd(f, {"execute": "screendump", "arguments": {"filename": sys.argv[3]}}))
    elif op == "keys":
        for k in sys.argv[3:]:
            print(keys(f, k)); time.sleep(0.15)
    elif op == "click":
        print(click(f, *[int(a) for a in sys.argv[3:7]]))
    elif op == "dclick":
        click(f, *[int(a) for a in sys.argv[3:7]]); print(click(f, *[int(a) for a in sys.argv[3:7]]))
    elif op == "raw":
        print(json.dumps(cmd(f, json.loads(sys.argv[3])), indent=1))
