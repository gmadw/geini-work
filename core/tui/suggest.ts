import { argumentChoices, filterCommands } from '../commands.ts'

export function closeSuggestions(state) {
  state.suggestions = []
  state.suggestOpen = false
  state.suggestIndex = 0
}

export function refreshSuggestions(state) {
  if (!state.commands?.length) {
    closeSuggestions(state)
    return
  }
  const text = String(state.input ?? '')
  const withArg = /^\/([^\s]+)\s+(\S*)$/.exec(text)
  if (withArg) {
    const choices = argumentChoices(withArg[1], state.runtime)
    if (!choices) {
      closeSuggestions(state)
      return
    }
    const prefix = withArg[2].toLowerCase()
    state.suggestions = choices
      .filter(choice => choice.value.toLowerCase().startsWith(prefix))
      .map(choice => ({
        ...choice,
        label: choice.value,
        insert: `/${withArg[1]} ${choice.value}`,
      }))
    state.suggestIndex = 0
    state.suggestOpen = state.suggestions.length > 0
    return
  }
  if (!/^\/[^\s]*$/.test(text)) {
    closeSuggestions(state)
    return
  }
  state.suggestions = filterCommands(state.commands, text.slice(1)).map(command => ({
    ...command,
    label: `/${command.name}${command.args ? ` ${command.args}` : ''}`,
    insert: `/${command.name}`,
  }))
  state.suggestIndex = 0
  state.suggestOpen = state.suggestions.length > 0
}

export function moveSuggestion(state, delta) {
  if (!state.suggestOpen || !state.suggestions.length) return false
  const count = state.suggestions.length
  state.suggestIndex = (state.suggestIndex + delta + count) % count
  return true
}

export function acceptSuggestion(state) {
  if (!state.suggestOpen) return null
  const suggestion = state.suggestions[state.suggestIndex]
  if (!suggestion) return null
  const value = suggestion.insert ?? `/${suggestion.name}`
  state.input = value
  state.cursor = Array.from(value).length
  closeSuggestions(state)
  return value
}

export function completeSuggestion(state) {
  if (!state.suggestOpen) return false
  const suggestion = state.suggestions[state.suggestIndex]
  if (!suggestion) return false
  const unique = state.suggestions.length === 1
  const base = suggestion.insert ?? `/${suggestion.name}`
  const value = suggestion.value !== undefined && unique ? base : `${base} `
  state.input = value
  state.cursor = Array.from(value).length
  closeSuggestions(state)
  return true
}
