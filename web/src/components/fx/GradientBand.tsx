import { useEffect, useRef, useState } from 'react'
import { cnm } from '@/utils/style'

type Tone = 'light' | 'dark'

interface GradientBandProps {
  tone?: Tone
  /** Edge the haze pools against. */
  from?: 'bottom' | 'top'
  /** Normalized origin of the radial flow, y up. */
  origin?: [number, number]
  /** Multiplies the haze alpha, for pages that need a stronger band. */
  intensity?: number
  className?: string
}

const VERT = `#version 300 es
in vec2 p;
void main(){ gl_Position = vec4(p, 0., 1.); }`

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec2 uPointer;
uniform vec2 uOrigin;
uniform float uFromTop;
uniform vec4 uC0;
uniform vec4 uC1;
uniform vec4 uC2;
uniform vec3 uStops;
uniform vec2 uFade;
out vec4 o;

float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){
  vec2 i = floor(p), f = fract(p), u = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p){
  float a = .5, s = 0.;
  for (int i = 0; i < 4; i++){ s += a * vn(p); p = p * 2.02 + 17.1; a *= .5; }
  return s;
}
float pattern(vec2 p, float t){
  float a = fbm(p + t * .35);
  float b = fbm(p + a - t * .2);
  return fbm(p + b * 1.1);
}

void main(){
  vec2 uv = gl_FragCoord.xy / uRes;
  float aspect = uRes.x / uRes.y;
  vec2 d = (uv - uOrigin) * vec2(aspect, 1.);
  vec2 dir = normalize(d + 1e-4);
  float len = length(d);

  float ph = fract(uTime * .06);
  float ph2 = fract(uTime * .06 + .5);
  float w = 1. - abs(1. - 2. * ph);
  vec2 q = d * 1.35;
  float s = mix(
    pattern(q - dir * ph2 * .9, uTime * .1),
    pattern(q - dir * ph * .9, uTime * .1),
    w
  );

  vec2 pd = (uv - uPointer) * vec2(aspect, 1.);
  s += exp(-dot(pd, pd) * 9.) * .22;
  s += exp(-len * len * 1.6) * .2;

  s = clamp((s - .22) / .62, 0., 1.);
  vec4 c = s < uStops.y
    ? mix(uC0, uC1, smoothstep(uStops.x, uStops.y, s))
    : mix(uC1, uC2, smoothstep(uStops.y, uStops.z, s));

  float v = uFromTop > .5 ? 1. - uv.y : uv.y;
  float t = smoothstep(uFade.x, uFade.y, v);
  float fade = 1. - t * t * (3. - 2. * t);
  o = c * fade;
}`

const PALETTE: Record<
  Tone,
  {
    c: [Array<number>, Array<number>, Array<number>]
    stops: [number, number, number]
  }
> = {
  light: {
    c: [
      [0, 0, 0, 0],
      [214, 182, 245, 0.55],
      [165, 109, 226, 0.7],
    ],
    stops: [0.15, 0.6, 1],
  },
  dark: {
    c: [
      [36, 16, 61, 0],
      [112, 56, 165, 0.7],
      [165, 109, 226, 0.95],
    ],
    stops: [0.1, 0.55, 1],
  },
}

const premul = ([r, g, b, a]: Array<number>, k = 1) => {
  const al = Math.min(1, a * k)
  return [(r / 255) * al, (g / 255) * al, (b / 255) * al, al] as const
}

const FALLBACK: Record<Tone, string> = {
  light: 'linear-gradient(to top, rgb(214 182 245 / 0.55), transparent 70%)',
  dark: 'linear-gradient(to top, rgb(112 56 165 / 0.7), transparent 75%)',
}

/** Airbrush haze: domain-warped fbm in a fragment shader, rendered small and upscaled for softness. */
export default function GradientBand({
  tone = 'light',
  from = 'bottom',
  origin = [0.5, 0],
  intensity = 1,
  className,
}: GradientBandProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const originKey = origin.join(',')

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
    })
    if (!gl) {
      setFailed(true)
      return
    }

    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)
      if (!sh) return null
      gl.shaderSource(sh, src)
      gl.compileShader(sh)
      return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : null
    }
    const vs = compile(gl.VERTEX_SHADER, VERT)
    const fs = compile(gl.FRAGMENT_SHADER, FRAG)
    const prog = gl.createProgram()
    if (!vs || !fs) {
      setFailed(true)
      return
    }
    gl.attachShader(prog, vs)
    gl.attachShader(prog, fs)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      setFailed(true)
      return
    }
    gl.useProgram(prog)

    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    )
    const loc = gl.getAttribLocation(prog, 'p')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)

    const u = (n: string) => gl.getUniformLocation(prog, n)
    const palette = PALETTE[tone]
    gl.uniform4fv(u('uC0'), premul(palette.c[0], intensity))
    gl.uniform4fv(u('uC1'), premul(palette.c[1], intensity))
    gl.uniform4fv(u('uC2'), premul(palette.c[2], intensity))
    gl.uniform3fv(u('uStops'), palette.stops)
    gl.uniform2f(u('uFade'), 0.05, 0.95)
    gl.uniform1f(u('uFromTop'), from === 'top' ? 1 : 0)
    const [ox, oy] = originKey.split(',').map(Number)
    gl.uniform2f(u('uOrigin'), ox, oy)
    const uRes = u('uRes')
    const uTime = u('uTime')
    const uPointer = u('uPointer')

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
    const fine = window.matchMedia('(pointer: fine)')
    let visible = false
    let raf = 0
    let last = 0
    let time = Math.random() * 40
    const pointer = { x: 0.5, y: -1, tx: 0.5, ty: -1 }

    const resize = () => {
      const r = wrap.getBoundingClientRect()
      const w = Math.max(2, Math.round(r.width * 0.25))
      const h = Math.max(2, Math.round(r.height * 0.25))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
        gl.uniform2f(uRes, w, h)
      }
    }

    const draw = () => {
      gl.uniform1f(uTime, time)
      gl.uniform2f(uPointer, pointer.x, pointer.y)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      if (now - last < 33) return
      const dt = Math.min((now - last) / 1000, 0.1)
      last = now
      time += dt
      pointer.x += (pointer.tx - pointer.x) * 0.06
      pointer.y += (pointer.ty - pointer.y) * 0.06
      draw()
    }

    const sync = () => {
      cancelAnimationFrame(raf)
      raf = 0
      if (!visible || document.hidden) return
      if (reduced.matches) {
        resize()
        draw()
        return
      }
      last = performance.now()
      raf = requestAnimationFrame(frame)
    }

    const io = new IntersectionObserver(
      (entries) => {
        visible = entries.some((e) => e.isIntersecting)
        if (visible) resize()
        sync()
      },
      { rootMargin: '120px' },
    )
    io.observe(wrap)

    let resizeTimer = 0
    const ro = new ResizeObserver(() => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        resize()
        if (reduced.matches && visible) draw()
      }, 150)
    })
    ro.observe(wrap)

    const onMove = (e: PointerEvent) => {
      if (!fine.matches || !visible) return
      const r = wrap.getBoundingClientRect()
      const inside =
        e.clientX >= r.left &&
        e.clientX <= r.right &&
        e.clientY >= r.top &&
        e.clientY <= r.bottom
      if (!inside) {
        pointer.ty = -1
        return
      }
      pointer.tx = (e.clientX - r.left) / r.width
      pointer.ty = 1 - (e.clientY - r.top) / r.height
    }
    const onLost = (e: Event) => {
      e.preventDefault()
      cancelAnimationFrame(raf)
      setFailed(true)
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('visibilitychange', sync)
    reduced.addEventListener('change', sync)
    canvas.addEventListener('webglcontextlost', onLost)

    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(resizeTimer)
      io.disconnect()
      ro.disconnect()
      window.removeEventListener('pointermove', onMove)
      document.removeEventListener('visibilitychange', sync)
      reduced.removeEventListener('change', sync)
      canvas.removeEventListener('webglcontextlost', onLost)
      gl.deleteProgram(prog)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      gl.deleteBuffer(buf)
    }
  }, [tone, from, originKey, intensity])

  return (
    <div
      ref={wrapRef}
      aria-hidden
      className={cnm('pointer-events-none absolute inset-0 -z-10', className)}
      style={
        failed
          ? {
              background:
                from === 'top'
                  ? FALLBACK[tone].replace('to top', 'to bottom')
                  : FALLBACK[tone],
            }
          : undefined
      }
    >
      {!failed && <canvas ref={canvasRef} className="h-full w-full" />}
    </div>
  )
}
