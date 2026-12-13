import { spawnProcess } from '@orca/process-host'
import { journalLegacyFileLockPath } from '../native-chat/agent-session-journal/journal-native-helper-path'

export async function renameDirectoryNoReplace(from: string, to: string): Promise<void> {
  const program = await journalLegacyFileLockPath()
  await new Promise<void>((resolve, reject) => {
    const child = spawnProcess({ program, args: ['--rename-no-replace', from, to], stdio: 'pipe' })
    child.stdin.end()
    child.stdout.resume()
    child.stderr.resume()
    child.once('error', reject)
    child.once('close', (code) => {
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(code === 9 ? 'destination_exists' : 'rename_no_replace_failed'))
      }
    })
  })
}
