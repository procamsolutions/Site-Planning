import { useEffect, useRef, useState } from 'react';
import { Logo } from './Logo';
import { useAccess } from './access';
import { siteConfig } from '../config';

const NAV = [
  { href: '#product', label: 'Product' },
  { href: '#workflow', label: 'Workflow' },
  ...(siteConfig.downloads.installer ? [{ href: '#download', label: 'Download' }] : []),
  { href: '#pricing', label: 'Pricing' },
  { href: '#company', label: 'Company' },
];

export function Header() {
  const { openAccess } = useAccess();
  const [solid, setSolid] = useState(false);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const on = () => setSolid(window.scrollY > 24);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>('a')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
      if (e.key === 'Tab' && menuRef.current) {
        // Keep focus within the toggle + menu while it is open.
        const items = [toggleRef.current!, ...menuRef.current.querySelectorAll<HTMLElement>('a, button')];
        const i = items.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey && i <= 0) {
          e.preventDefault();
          items[items.length - 1].focus();
        } else if (!e.shiftKey && i === items.length - 1) {
          e.preventDefault();
          items[0].focus();
        }
      }
    };
    const onResize = () => window.innerWidth >= 900 && setOpen(false);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    document.documentElement.classList.add('menu-open');
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      document.documentElement.classList.remove('menu-open');
    };
  }, [open]);

  return (
    <header className={`site-header ${solid || open ? 'is-solid' : ''}`}>
      <div className="site-header__inner">
        <a href="#top" className="site-header__brand" aria-label="Auvren, back to top">
          <Logo />
        </a>
        <nav className="site-nav" aria-label="Primary">
          <ul>
            {NAV.map((n) => (
              <li key={n.href}>
                <a href={n.href}>{n.label}</a>
              </li>
            ))}
          </ul>
        </nav>
        <div className="site-header__actions">
          <button className="btn btn--primary btn--sm site-header__cta" onClick={() => openAccess()}>
            Request access
          </button>
          <button
            ref={toggleRef}
            className="icon-btn menu-toggle"
            aria-expanded={open}
            aria-controls="mobile-menu"
            aria-label={open ? 'Close menu' : 'Open menu'}
            onClick={() => setOpen((o) => !o)}
          >
            <span className="menu-toggle__bars" data-open={open} aria-hidden="true">
              <span />
              <span />
            </span>
          </button>
        </div>
      </div>
      <div id="mobile-menu" ref={menuRef} className="mobile-menu" data-open={open} hidden={!open}>
        <nav aria-label="Mobile">
          <ul>
            {NAV.map((n, i) => (
              <li key={n.href} style={{ transitionDelay: `${40 + i * 35}ms` }}>
                <a href={n.href} onClick={() => setOpen(false)}>
                  {n.label}
                  <span aria-hidden="true">→</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <button
          className="btn btn--primary btn--block"
          onClick={() => {
            setOpen(false);
            openAccess();
          }}
        >
          Request access
        </button>
      </div>
    </header>
  );
}
