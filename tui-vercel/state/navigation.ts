import { SECTIONS } from '../../tui/places.js'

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
    { value: 'ios', label: 'iOS' },
    { value: 'android', label: 'Android' },
] as const
export type Platform = keyof typeof SECTIONS
export type ProjectTab = (typeof projectTabs)[number]['value']
export class Navigation {
    tab: ProjectTab = 'run'
    store: Platform = 'ios'
    account?: (typeof accountTabs)[number]['value']
    platform: Platform = 'ios'
    section = SECTIONS.ios[0].section
    openAccount(platform: Platform = 'ios', section = SECTIONS[platform][0].section) {
        this.account = 'credentials'
        this.platform = platform
        this.section = section
    }
}
