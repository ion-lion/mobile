"""Find the fixture PNG's spatial RGB signature in a native screenshot, not just an image node."""
import struct
import subprocess

WIDTH = 240
GRID = 12

def frame(path, w, h):
    raw = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path), '-vf',
        f'scale={w}:{h}:flags=area', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], timeout=10)
    if len(raw) != w*h*3:
        raise ValueError(f'Unexpected RGB buffer for {path}')
    return [tuple(raw[i:i+3]) for i in range(0,len(raw),3)]

def match(path, template):
    with path.open('rb') as f:
        w, h = struct.unpack('>II', f.read(24)[16:24])
    height = round(h*WIDTH/w)
    p = frame(path, WIDTH, height)
    # Search centred square renderings at a range of sizes. Compare the interior
    # only (native border-radius) and require distinctive teal/green samples.
    grid = [(x,y,template[y*GRID+x]) for y in range(1,11) for x in range(1,11)]
    strong = sorted([(x,y,c) for x,y,c in grid if c[1] >= 125], key=lambda t:-t[2][1])
    if len(strong) < 8:
        raise ValueError('Unexpected PNG colour signature')
    best = None
    for size in range(80, WIDTH+1, 2):
        d = [round((i+.5)*size/GRID) for i in range(GRID)]
        center = (WIDTH-size)//2
        for x0 in range(max(0,center-10), min(WIDTH-size,center+10)+1,2):
            for y0 in range(0,height-size+1,2):
                def at(x,y):
                    return p[(y0+d[y])*WIDTH+x0+d[x]]
                if any((lambda c: c[1] < 106 or c[1]-c[0] < 48)(at(x,y)) for x,y,_ in strong[:5]):
                    continue
                if sum(max(abs(a-b) for a,b in zip(at(x,y),c)) <= 32 for x,y,c in strong) < len(strong)*.7:
                    continue
                mae = sum(sum(abs(a-b) for a,b in zip(at(x,y),c)) for x,y,c in grid)/(3*len(grid))
                if mae <= 14 and (best is None or mae < best['mean_rgb_error']):
                    best = dict(mean_rgb_error=round(mae,3), screenshot_pixels=[w,h],
                                estimated_image_box_pixels=[round(v*w/WIDTH) for v in (x0,y0,size,size)])
    return best
