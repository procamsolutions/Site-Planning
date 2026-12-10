// User accounts on a camera or recorder (Inspector/DeviceLoginsSection.swift).
import { useState } from 'react'
import type { DeviceLogin } from '../../shared/model/types'
import { MAX_LOGINS, setLoginCount } from '../../shared/model/defaults'
import { Row, Section, Stepper } from './fields'

type Edit = (recipe: (logins: DeviceLogin[]) => void) => void

export function Logins({ logins, edit }: { logins: DeviceLogin[]; edit: Edit }) {
  return (
    <Section title="User Logins"
      footer="Saved in the project file as unencrypted text, so share it only with people who should have these logins.">
      <Row label="Number of Logins">
        <Stepper label="Number of Logins" value={logins.length} min={0} max={MAX_LOGINS}
          onChange={(v) => edit((list) => setLoginCount(list, v))} />
      </Row>
      {logins.map((login, index) => <Login key={login.id} number={index + 1} login={login} edit={edit} />)}
    </Section>
  )
}

function Login({ number, login, edit }: { number: number; login: DeviceLogin; edit: Edit }) {
  const [revealed, setRevealed] = useState(false)
  const change = (key: 'role' | 'username' | 'password', value: string) => edit((list) => {
    const found = list.find((l) => l.id === login.id)
    if (found) found[key] = value
  })
  const field = (label: string, key: 'role' | 'username' | 'password', placeholder: string, type = 'text') => (
    <input aria-label={`${label} ${number}`} type={type} placeholder={placeholder} value={login[key]}
      autoComplete="off" spellCheck={false} onChange={(e) => change(key, e.target.value)} />
  )
  return (
    <div className="login">
      <div className="row">
        <b>Login {number}</b>
        <button title="Remove this login" aria-label={`Remove Login ${number}`}
          onClick={() => edit((list) => {
            const at = list.findIndex((l) => l.id === login.id)
            if (at >= 0) list.splice(at, 1)
          })}>−</button>
      </div>
      {field('Role', 'role', 'Admin, Owner, Viewer…')}
      {field('Username', 'username', 'admin')}
      <div className="row">
        {field('Password', 'password', 'Password', revealed ? 'text' : 'password')}
        <button aria-pressed={revealed} aria-label={`${revealed ? 'Hide' : 'Show'} Password ${number}`}
          onClick={() => setRevealed(!revealed)}>{revealed ? 'Hide' : 'Show'}</button>
        <button disabled={!login.password} aria-label={`Copy Password ${number}`}
          onClick={() => window.api.copyText(login.password)}>Copy</button>
      </div>
    </div>
  )
}
