import { useEffect, useRef, useState } from 'react';
import anime from 'animejs';

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = () => matchMedia('(pointer: fine)').matches;
const lerp = (a, b, t) => a + (b - a) * t;

// ---- Cursor ---------------------------------------------------------------
// Dot tracks the pointer exactly; the ring trails it and grows over
// [data-cursor] targets, showing that attribute's value as a label.
export function Cursor() {
  const ring = useRef(null);
  const dot = useRef(null);
  const tag = useRef(null);
  const [label, setLabel] = useState('');

  useEffect(() => {
    if (reducedMotion() || !finePointer()) return;
    document.documentElement.classList.add('has-cursor');
    const target = { x: innerWidth / 2, y: innerHeight / 2 };
    const pos = { ...target };
    let scale = 1;
    let goal = 1;
    let raf;

    const move = (e) => { target.x = e.clientX; target.y = e.clientY; };
    const over = (e) => {
      const el = e.target.closest?.('[data-cursor]');
      goal = el ? 2.2 : 1;
      setLabel(el?.dataset.cursor ?? '');
    };
    const down = () => { goal *= 0.8; };
    const up = () => { goal /= 0.8; };
    const frame = () => {
      pos.x = lerp(pos.x, target.x, 0.2);
      pos.y = lerp(pos.y, target.y, 0.2);
      scale = lerp(scale, goal, 0.16);
      ring.current.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%) scale(${scale})`;
      // The label rides with the ring but is never scaled, so its text stays crisp.
      tag.current.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0) translate(-50%, -50%)`;
      dot.current.style.transform = `translate3d(${target.x}px, ${target.y}px, 0) translate(-50%, -50%)`;
      raf = requestAnimationFrame(frame);
    };
    frame();
    addEventListener('pointermove', move, { passive: true });
    addEventListener('pointerover', over, { passive: true });
    addEventListener('pointerdown', down);
    addEventListener('pointerup', up);
    return () => {
      cancelAnimationFrame(raf);
      document.documentElement.classList.remove('has-cursor');
      removeEventListener('pointermove', move);
      removeEventListener('pointerover', over);
      removeEventListener('pointerdown', down);
      removeEventListener('pointerup', up);
    };
  }, []);

  return (
    <>
      <div className="cursor-ring" ref={ring} aria-hidden="true" />
      <div className={`cursor-label${label ? ' on' : ''}`} ref={tag} aria-hidden="true">{label}</div>
      <div className="cursor-dot" ref={dot} aria-hidden="true" />
    </>
  );
}

// ---- Scramble -------------------------------------------------------------
// "Decrypts" text into place: each character cycles through cipher glyphs
// before locking, left to right. Runs when first scrolled into view.
const NOISE = '0123456789abcdef/<>[]=+*#·';

export function Scramble({ text, as: Tag = 'span', className = '', delay = 0, duration = 900, play = true }) {
  const el = useRef(null);

  useEffect(() => {
    const node = el.current;
    if (reducedMotion()) { node.textContent = text; return; }
    node.textContent = text.replace(/\S/g, '·');
    let raf;
    let timer;
    const run = () => {
      const start = performance.now();
      const tick = (now) => {
        const t = Math.min(1, (now - start) / duration);
        let out = '';
        for (let i = 0; i < text.length; i++) {
          const lock = i / text.length;
          if (text[i] === ' ' || t > lock * 0.75 + 0.25) out += text[i];
          else out += NOISE[(Math.random() * NOISE.length) | 0];
        }
        node.textContent = out;
        if (t < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    };
    if (!play) return () => {};
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      timer = setTimeout(run, delay);
    }, { threshold: 0.4 });
    io.observe(node);
    return () => { io.disconnect(); clearTimeout(timer); cancelAnimationFrame(raf); };
  }, [text, delay, duration, play]);

  return (
    <Tag className={className}>
      <span ref={el} aria-hidden="true">{text}</span>
      <span className="sr-only">{text}</span>
    </Tag>
  );
}

// ---- Magnetic -------------------------------------------------------------
// Pulls its child toward the pointer while hovered, springs back on leave.
export function Magnetic({ children, strength = 0.28 }) {
  const el = useRef(null);
  useEffect(() => {
    if (reducedMotion() || !finePointer()) return;
    const node = el.current;
    const move = (e) => {
      const r = node.getBoundingClientRect();
      const x = (e.clientX - r.left - r.width / 2) * strength;
      const y = (e.clientY - r.top - r.height / 2) * strength;
      anime.remove(node);
      anime({ targets: node, translateX: x, translateY: y, duration: 400, easing: 'easeOutQuad' });
    };
    const leave = () => {
      anime.remove(node);
      anime({ targets: node, translateX: 0, translateY: 0, duration: 900, easing: 'easeOutElastic(1, .45)' });
    };
    node.addEventListener('pointermove', move);
    node.addEventListener('pointerleave', leave);
    return () => {
      anime.remove(node);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerleave', leave);
    };
  }, [strength]);
  return <div className="magnetic" ref={el}>{children}</div>;
}

// ---- Reveal ---------------------------------------------------------------
// Fades and lifts [data-reveal] children of a panel in a stagger when the
// panel first enters the viewport.
export function useReveal() {
  const ref = useRef(null);
  useEffect(() => {
    const node = ref.current;
    const items = node.querySelectorAll('[data-reveal]');
    if (reducedMotion()) return;
    items.forEach((i) => { i.style.opacity = 0; });
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      anime({
        targets: items,
        opacity: [0, 1],
        translateY: [28, 0],
        filter: ['blur(8px)', 'blur(0px)'],
        duration: 1100,
        delay: anime.stagger(70),
        easing: 'cubicBezier(0.16, 1, 0.3, 1)',
      });
    }, { threshold: 0.2 });
    io.observe(node);
    return () => io.disconnect();
  }, []);
  return ref;
}

// ---- Preloader ------------------------------------------------------------
export function Preloader({ onDone }) {
  const root = useRef(null);
  const count = useRef(null);

  useEffect(() => {
    const hide = () => { root.current.style.display = 'none'; };
    if (reducedMotion()) { hide(); onDone(); return; }
    const n = { v: 0 };
    const tl = anime.timeline({ easing: 'easeInOutQuart' });
    tl.add({
      targets: n,
      v: 100,
      duration: 1500,
      round: 1,
      update: () => { count.current.textContent = String(n.v).padStart(3, '0'); },
    }).add({
      targets: root.current,
      opacity: [1, 0],
      duration: 700,
      easing: 'easeOutQuad',
      begin: onDone,
      complete: hide,
    });
    return () => tl.pause();
  }, [onDone]);

  return (
    <div className="preloader" ref={root} aria-hidden="true">
      <div className="pre-inner">
        <Scramble className="pre-label" text="DERIVING VAULT" duration={1300} />
        <span className="pre-count" ref={count}>000</span>
      </div>
    </div>
  );
}
