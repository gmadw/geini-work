import { main } from '../src/cli.js'

main(process.argv.slice(2)).catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  process.stderr.write(`geini: ${message}\n`)
  process.exit(1)
})