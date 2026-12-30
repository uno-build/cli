import { SECTIONS } from '../lib/places.js'

export const projectTabs = [
    { value: 'run', label: 'Run' },
    { value: 'build', label: 'Build' },
    { value: 'submit', label: 'Submit' },
] as const
export const accountTabs = [
    { value: 'credentials', label: 'Build Credentials' },
    { value: 'cloud', label: 'Cloud' },
] as const
export const storeTabs = [
    { value: 'ios', label: 'App Store (iOS)' },
    { value: 'android', label: 'Play Store (Android)' },
] as const
export const platforms = [
    { value: 'apple', label: 'Apple' },
    { value: 'android', label: 'Android' },
] as const
export type StorePlatform = (typeof storeTabs)[number]['value']
export type Platform = keyof typeof SECTIONS
export type ProjectTab = (typeof projectTabs)[number]['value']
export class Navigation {
    tab: ProjectTab = 'run'
    store: StorePlatform = 'ios'
    account?: (typeof accountTabs)[number]['value']
    platform: Platform = 'apple'
    section = SECTIONS.apple[0].section
    openAccount(platform: Platform = 'apple', section = SECTIONS[platform][0].section) {
        this.account = 'credentials'
        this.platform = platform
        this.section = section
    }
}
