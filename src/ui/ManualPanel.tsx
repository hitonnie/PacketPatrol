import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type Article, MANUAL, searchManual } from '../content/manual';
import { useUi } from './ctx';
import { Icon } from './icons';
import { useLanguage } from './Language';
import './manual.css';

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('`')) out.push(<code key={`${key}-${i++}`}>{tok.slice(1, -1)}</code>);
    else if (tok.startsWith('**')) out.push(<strong key={`${key}-${i++}`}>{tok.slice(2, -2)}</strong>);
    else out.push(<em key={`${key}-${i++}`}>{tok.slice(1, -1)}</em>);
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface ManualSection {
  title: string | null;
  blocks: ReactNode[];
}

function readArticle(body: string, translate: (text: string) => string): ManualSection[] {
  const lines = body.split('\n');
  const sections: ManualSection[] = [{ title: null, blocks: [] }];
  let out = sections[0].blocks;
  let list: string[] = [];
  let ordered = false;
  let code: string[] | null = null;
  let para: string[] = [];
  const flushList = () => {
    if (list.length) {
      const List = ordered ? 'ol' : 'ul';
      out.push(<List key={`list${out.length}`}>{list.map((l, i) => <li key={i}>{inline(translate(l), `li${out.length}-${i}`)}</li>)}</List>);
    }
    list = [];
  };
  const flushPara = () => {
    if (para.length) out.push(<p key={`p${out.length}`}>{inline(translate(para.join(' ')), `p${out.length}`)}</p>);
    para = [];
  };
  for (const l of lines) {
    if (l.startsWith('```')) {
      if (code) {
        out.push(<pre key={`pre${out.length}`} tabIndex={0}><code>{code.join('\n')}</code></pre>);
        code = null;
      } else {
        flushList();
        flushPara();
        code = [];
      }
      continue;
    }
    if (code) {
      code.push(l);
      continue;
    }
    if (l.startsWith('## ')) {
      flushList();
      flushPara();
      out = [];
      sections.push({ title: l.slice(3), blocks: out });
    } else if (/^(-|\d+\.) /.test(l)) {
      flushPara();
      const nextOrdered = !l.startsWith('- ');
      if (ordered !== nextOrdered) flushList();
      ordered = nextOrdered;
      list.push(l.slice(l.indexOf(' ') + 1));
    } else if (!l.trim()) {
      flushList();
      flushPara();
    } else {
      flushList();
      para.push(l);
    }
  }
  flushList();
  flushPara();
  return sections.filter((section) => section.blocks.length);
}

const sectionNames: Record<Article['section'], string> = {
  'Start here': 'Start here', Method: 'Troubleshooting', 'Layer 1–2': 'Cables & switching',
  'Layer 3': 'IP & routing', Services: 'Network services', 'Wireless & power': 'Wi-Fi & power',
  Security: 'Security', Reference: 'Quick reference',
};

export function ManualPanel() {
  const { ui, setUi } = useUi();
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [view, setView] = useState<'topics' | 'article'>('article');
  const search = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const current = MANUAL.find((article) => article.id === ui.manualArticle) ?? MANUAL[0];
  const results = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/);
    const ranked = searchManual(query);
    if (!query.trim()) return ranked;
    const local = MANUAL.filter((article) => words.every((word) =>
      (t(article.title) + ' ' + t(sectionNames[article.section])).toLocaleLowerCase().includes(word)));
    return [...new Set([...local, ...ranked])];
  }, [query, t]);
  const sections = useMemo(() => readArticle(current.body, t), [current, t]);
  const groups = [...new Set(results.map((article) => article.section))];
  const filtering = Boolean(query.trim());

  useEffect(() => heading.current?.focus(), [current.id]);

  const selectArticle = (id: string) => {
    setUi((state) => ({ ...state, manualArticle: id }));
    setView('article');
    requestAnimationFrame(() => heading.current?.focus());
  };

  const pinButton = (section: string | null) => {
    const pinned = ui.manualPin?.article === current.id && ui.manualPin.section === section;
    const label = t(pinned ? 'Show pinned reference' : section ? 'Pin section' : 'Pin topic');
    return (
      <button type="button" className={'manual-btn ' + (section ? 'manual-btn-subtle' : 'manual-btn-primary')}
        aria-label={section ? label + ': ' + t(section) : undefined}
        onClick={() => setUi((state) => ({ ...state, drawer: null, manualPin: { article: current.id, section, collapsed: false } }))}>
        <Icon name={pinned ? 'check' : 'pin'} size={16} />
        {label}
      </button>
    );
  };

  return (
    <div className="manual-split" data-manual-reading data-view={view}>
      <button type="button" className="manual-btn manual-view-switch" aria-expanded={view === 'topics'}
        onClick={() => {
          setView(view === 'topics' ? 'article' : 'topics');
          requestAnimationFrame(() => (view === 'topics' ? heading.current : search.current)?.focus());
        }}>
        <Icon name="list" size={16} /> {t(view === 'topics' ? 'Back to topic' : 'Browse topics')}
      </button>
      <nav className="manual-nav" aria-label={t('Manual topics')}>
        <div className="manual-search">
          <Icon name="search" size={17} />
          <input ref={search} type="search" placeholder={t('Search topics or commands')} value={query}
            onChange={(event) => setQuery(event.target.value)} aria-label={t('Search the manual')} />
        </div>
        <div className="manual-topics">
          {filtering && <p className="manual-topics-label" role="status">{t(results.length ? 'Search results' : 'No matching topics. Try a device, symptom or command.')}</p>}
          {(filtering ? [null] : groups).map((group) => (
            <div className="manual-topic-group" key={group ?? 'results'}>
              {group && <h3>{t(sectionNames[group])}</h3>}
              {(group ? results.filter((article) => article.section === group) : results).map((article) => (
                <button key={article.id} type="button" className="manual-topic" onClick={() => selectArticle(article.id)}
                  aria-current={article.id === current.id ? 'true' : undefined}>
                  {t(article.title)}
                  {ui.manualPin?.article === article.id && <Icon name="pin" size={15} title={t('Pinned reference')} />}
                </button>
              ))}
            </div>
          ))}
        </div>
      </nav>
      <article key={current.id} className="manual-reader manual-article" tabIndex={0} aria-label={t(current.title)}>
        <header className="manual-heading">
          <div>
            <div className="manual-kicker">{t(sectionNames[current.section])}</div>
            <h2 ref={heading} tabIndex={-1}>{t(current.title)}</h2>
          </div>
          {pinButton(null)}
        </header>
        <div className="manual-copy">
          {sections.map(({ title, blocks }) => (
            <section className={title ? 'manual-section' : undefined} key={title ?? 'intro'}>
              {title && <div className="manual-section-head"><h3>{t(title)}</h3>{pinButton(title)}</div>}
              {blocks}
            </section>
          ))}
        </div>
      </article>
    </div>
  );
}

export function PinnedManual() {
  const { ui, setUi, openManual } = useUi();
  const { t } = useLanguage();
  const pin = ui.manualPin;
  const reader = useRef<HTMLDivElement>(null);
  const article = MANUAL.find((entry) => entry.id === pin?.article);
  const sections = useMemo(() => article ? readArticle(article.body, t) : [], [article, t]);
  const subsection = sections.find(({ title }) => title && title === pin?.section);

  useEffect(() => {
    if (pin && !pin.collapsed && reader.current) {
      reader.current.scrollTop = 0;
      reader.current.focus({ preventScroll: true });
    }
  }, [pin]);

  if (!pin || !article) return null;
  return (
    <aside className="manual-pin" aria-label={t('Pinned reference')} data-manual-reading>
      <header className="manual-pin-head">
        <div className="manual-pin-label">
          <span className="manual-kicker"><Icon name="pin" size={15} />{t('Pinned reference')}</span>
          <h2 title={t(subsection?.title ?? article.title)}>{t(subsection?.title ?? article.title)}</h2>
        </div>
        <div className="manual-pin-actions">
          <button type="button" className="manual-btn manual-btn-icon" title={t('Open topic in manual')} aria-label={t('Open topic in manual')} onClick={() => openManual(article.id)}>
            <Icon name="book" size={17} />
          </button>
          <button type="button" className="manual-btn manual-btn-icon" title={t(pin.collapsed ? 'Expand reference' : 'Collapse reference')}
            aria-label={t(pin.collapsed ? 'Expand reference' : 'Collapse reference')} aria-expanded={!pin.collapsed}
            onClick={() => setUi((state) => ({ ...state, manualPin: { ...pin, collapsed: !pin.collapsed } }))}>
            <Icon name={pin.collapsed ? 'chevronRight' : 'chevronDown'} size={17} />
          </button>
          <button type="button" className="manual-btn manual-btn-icon" title={t('Unpin reference')} aria-label={t('Unpin reference')}
            onClick={() => {
              setUi((state) => ({ ...state, manualPin: null }));
              document.querySelector<HTMLElement>('.workspace')?.focus();
            }}>
            <Icon name="close" size={17} />
          </button>
        </div>
      </header>
      {!pin.collapsed && <div className="manual-pin-copy manual-article" ref={reader} tabIndex={0} aria-label={t(subsection?.title ?? article.title)}>
        {subsection ? subsection.blocks : sections.map(({ title, blocks }) => (
          <section key={title ?? 'intro'}>{title && <h3>{t(title)}</h3>}{blocks}</section>
        ))}
      </div>}
    </aside>
  );
}
