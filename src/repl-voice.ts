// REPL 的自动朗读：把一段回复经 TTS 合成后在后台播放；失败只提示，不影响会话。
import { t } from '../core/i18n.ts'

export async function readAloud(config, text, output) {
  const spoken = String(text ?? '').trim()
  if (!spoken) return
  try {
    const { speakTextAloud, speechText } = await import('./voice.ts')
    if (!speechText(spoken)) return
    await speakTextAloud(spoken, { config })
  } catch (error) {
    output?.(t('朗读失败：{error}', { error: error.message }))
  }
}