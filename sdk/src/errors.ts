import idl from './idl/brake.json'

export interface ProgramError {
  code: number
  name: string
  message: string
}

/** The program's own refusal for a custom error number, if it is one. */
export function programError(code: number): ProgramError | null {
  const found = idl.errors.find((e) => e.code === code)
  return found ? { code, name: found.name, message: found.msg } : null
}
