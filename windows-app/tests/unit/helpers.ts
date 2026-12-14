import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeCamPlan } from '../../src/shared/format/camplan'

export const fixturePath = (name: string) => join(__dirname, '../compat/fixtures', name)
export const fixtureText = (name: string) => readFileSync(fixturePath(name), 'utf8')
export const loadFixture = (name: string) => decodeCamPlan(fixtureText(name))
export const reference = JSON.parse(readFileSync(join(__dirname, '../reference/apple-reference.json'), 'utf8'))
