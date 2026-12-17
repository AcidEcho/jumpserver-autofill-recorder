"""生成扩展图标：蓝色圆角方块 + 白色录制环。纯标准库手写 PNG。"""
import zlib
import struct
import os

SS = 4  # 超采样倍数，用于抗锯齿


def chunk(tag, data):
    return (struct.pack('>I', len(data)) + tag + data
            + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF))


def write_png(path, w, h, rows):
    raw = b''
    for row in rows:
        raw += b'\x00' + b''.join(bytes(p) for p in row)
    ihdr = struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)
    blob = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr)
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))
    with open(path, 'wb') as f:
        f.write(blob)


def rounded_rect(x, y, s, r):
    """判断点是否在圆角矩形内（左上角在 0,0，边长 s，圆角半径 r）"""
    cx = min(max(x, r), s - r)
    cy = min(max(y, r), s - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def render(size):
    n = size * SS
    bg = (30, 111, 217)      # #1E6FD9
    white = (255, 255, 255)
    r = n * 0.22            # 圆角
    c = n / 2.0
    ring_r = n * 0.30       # 外环中心半径
    ring_w = n * 0.085      # 环宽
    dot_r = n * 0.115       # 中心点

    # 先画大图
    big = []
    for py in range(n):
        row = []
        for px in range(n):
            x = px + 0.5
            y = py + 0.5
            if not rounded_rect(x, y, n, r):
                row.append((0, 0, 0, 0))
                continue
            d = ((x - c) ** 2 + (y - c) ** 2) ** 0.5
            on_ring = abs(d - ring_r) <= ring_w / 2.0
            in_dot = d <= dot_r
            if on_ring or in_dot:
                row.append((white[0], white[1], white[2], 255))
            else:
                row.append((bg[0], bg[1], bg[2], 255))
        big.append(row)

    # 缩小（box filter）到目标尺寸
    out = []
    for oy in range(size):
        row = []
        for ox in range(size):
            ar = ag = ab = aa = 0
            for dy in range(SS):
                for dx in range(SS):
                    p = big[oy * SS + dy][ox * SS + dx]
                    ar += p[0] * p[3]
                    ag += p[1] * p[3]
                    ab += p[2] * p[3]
                    aa += p[3]
            cnt = SS * SS
            if aa == 0:
                row.append((0, 0, 0, 0))
            else:
                row.append((ar // aa, ag // aa, ab // aa, aa // cnt))
        out.append(row)
    return out


def main():
    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'icons')
    os.makedirs(out_dir, exist_ok=True)
    for size in (16, 48, 128):
        write_png(os.path.join(out_dir, 'icon%d.png' % size), size, size, render(size))
        print('icon%d.png' % size)


if __name__ == '__main__':
    main()
