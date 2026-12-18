// Windows ships npm.cmd, which needs cmd.exe. Only pass trusted arguments here,
// since cmd interprets shell metacharacters. Project paths go in cwd.
export function npmCommand(args, platform = process.platform) {
    return platform === 'win32'
        ? ['cmd.exe', ['/d', '/c', 'npm.cmd', ...args]]
        : ['npm', args]
}
