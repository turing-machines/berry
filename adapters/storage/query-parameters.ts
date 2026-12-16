type Parameter = string | number | Uint8Array | null
export type Row = Readonly<Record<string, unknown>>
export type Queries<T> = Generator<{sql: string; values: Parameter[]}, T, readonly Row[]>

// Bind in SQL text order. A conditional predicate carries its own parameter
// in either driver, including when it occurs inside a subquery.
export function queryParameters(postgres: boolean) {
  const values: Parameter[] = []
  function bind(value: Parameter) {
    values.push(value)
    return postgres ? '$' + values.length : '?'
  }
  return {values, bind}
}

// The statement sequence runs entirely within the driver's transaction.
// SQLite steps it synchronously. PostgreSQL awaits the same row decisions.
export function statements(postgres: boolean) {
  return (parts: TemplateStringsArray, ...parameters: Parameter[]) => {
    const {values, bind} = queryParameters(postgres)
    let sql = parts[0]!
    for (const [i, parameter] of parameters.entries()) sql += bind(parameter) + parts[i + 1]
    return {sql, values}
  }
}
