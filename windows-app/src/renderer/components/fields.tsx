// Form controls shared by the sidebar, toolbar and inspector.
import { useState, type ReactNode } from 'react'
import { formatNumber } from '../../shared/export/format'
import { fromDisplay, lengthSymbol, toDisplay } from '../../shared/model/units'

export const Section = ({ title, children, footer }: { title?: string; children: ReactNode; footer?: string }) => (
  <section className="group">
    {title && <h3>{title}</h3>}
    <div className="box">{children}</div>
    {footer && <p className="hint">{footer}</p>}
  </section>
)

export const Row = ({ label, children, title }: { label: ReactNode; children: ReactNode; title?: string }) => (
  <div className="row" title={title}><span className="label">{label}</span><span className="value">{children}</span></div>
)

export function TextField({ label, value, onChange, placeholder, mono }: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; mono?: boolean
}) {
  return (
    <Row label={label}>
      <input aria-label={label} type="text" className={mono ? 'mono' : undefined} value={value} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} />
    </Row>
  )
}

/** Commits on Enter or when focus leaves, and only if something was typed, so showing a
 *  rounded value never rounds the stored one. */
export function NumberInput({ label, value, onCommit, digits = 2 }: {
  label: string; value: number; onCommit: (value: number) => void; digits?: number
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const parsed = Number(draft.trim().replace(',', '.'))
    if (draft.trim() && Number.isFinite(parsed)) onCommit(parsed)
    setDraft(null)
  }
  return (
    <input aria-label={label} className="number" type="text" inputMode="decimal"
      value={draft ?? formatNumber(value, 0, digits).replace(/[,\s](?=\d{3})/g, '')}
      onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') { commit(); e.currentTarget.blur() }
        if (e.key === 'Escape') setDraft(null)
      }} />
  )
}

export const NumberField = ({ label, unit, ...props }: {
  label: string; value: number; onCommit: (value: number) => void; unit?: string; digits?: number
}) => (
  <Row label={label}><NumberInput label={label} {...props} />{unit && <span className="unit">{unit}</span>}</Row>
)

/** A length stored in meters, typed and shown in the current display units. */
export const LengthField = ({ label, meters, onCommit, digits = 2 }: {
  label: string; meters: number; onCommit: (meters: number) => void; digits?: number
}) => (
  <NumberField label={label} value={toDisplay(meters)} unit={lengthSymbol()} digits={digits}
    onCommit={(value) => onCommit(fromDisplay(value))} />
)

/** A dropdown with headed groups of options. */
export function GroupedSelect<T extends string>({ label, value, groups, onChange }: {
  label: string; value: T; groups: [string, (readonly [T, string])[]][]; onChange: (value: T) => void
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {groups.map(([title, options]) => (
        <optgroup key={title} label={title}>
          {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
        </optgroup>
      ))}
    </select>
  )
}

export function Select<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: (readonly [T, string])[]; onChange: (value: T) => void
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
    </select>
  )
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: (readonly [T, ReactNode, string?])[]; onChange: (value: T) => void
}) {
  return (
    <span className="segmented" role="radiogroup" aria-label={label}>
      {options.map(([id, content, title]) => (
        <button key={id} role="radio" aria-checked={value === id} className={value === id ? 'on' : undefined} title={title ?? id}
          aria-label={title ?? id} onClick={() => onChange(id)}>{content}</button>
      ))}
    </span>
  )
}

export function Slider({ label, value, min, max, step, onChange }: {
  label: string; value: number; min: number; max: number; step: number; onChange: (value: number) => void
}) {
  return (
    <input aria-label={label} type="range" min={min} max={max} step={step} value={Math.min(Math.max(value, min), max)}
      onChange={(e) => onChange(Number(e.target.value))} />
  )
}

/** A whole number with step buttons. Typing applies only when finished, so "1" on the way to
 *  "12" never drops the items in between. */
export function Stepper({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange: (value: number) => void
}) {
  const set = (v: number) => onChange(Math.min(Math.max(Math.trunc(v), min), max))
  return (
    <span className="stepper">
      <NumberInput label={label} value={value} digits={0} onCommit={set} />
      <button aria-label={`Fewer: ${label}`} disabled={value <= min} onClick={() => set(value - 1)}>−</button>
      <button aria-label={`More: ${label}`} disabled={value >= max} onClick={() => set(value + 1)}>+</button>
    </span>
  )
}
