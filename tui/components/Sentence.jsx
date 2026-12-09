import { Box } from 'ink'
import { openBrowser } from '../../lib/browser.js'
import { splitUrls } from '../events.js'
import { theme } from '../theme.js'
import { Button } from './Button.jsx'
import { Selectable } from './Selectable.jsx'

// A line of text with links in it, to a button or to another place of the screen, like + Run in
// + Run starts the app: each link a Button of the link variant, which takes clicks but no focus,
// and the text around it selected like any other (see Selectable). Any http(s) URL in a string
// part, or a { url } part, renders as a url Button that opens in the browser.
// parts: a string, in color, { link, onPress }, or { url }. align: left or center.
export function Sentence({ parts, color = theme.text.tertiary, align = 'left', inert = false }) {
    const expanded = parts.flatMap((part) => (typeof part === 'string' ? splitUrls(part) : [part]))
    return (
        <Box justifyContent={align === 'center' ? 'center' : 'flex-start'} flexWrap="wrap">
            {expanded.flatMap((part, i) =>
                typeof part === 'string' ? (
                    // Word by word, each with the spaces after it, so that a line too long wraps
                    // between words, and a link goes on with the line instead of under all of it.
                    part.match(/\S+\s*|\s+/g)?.map((word, j) => (
                        <Selectable key={`${i}-${j}`} inert={inert} lines={[{ text: word, color }]} />
                    )) ?? []
                ) : part.url ? (
                    <Button
                        key={`${i}`}
                        label={part.url}
                        variant="url"
                        focusable={false}
                        inert={inert}
                        onPress={() => openBrowser(part.url)}
                    />
                ) : (
                    // A link word by word too, each a Button that opens it.
                    part.link.match(/\S+\s*/g).map((word, j) => (
                        <Button
                            key={`${i}-${j}`}
                            label={word}
                            variant="link"
                            focusable={false}
                            inert={inert}
                            onPress={part.onPress}
                        />
                    ))
                ),
            )}
        </Box>
    )
}
