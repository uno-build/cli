import { Box } from 'ink'
import { theme } from '../theme.js'
import { Button } from './Button.jsx'
import { Selectable } from './Selectable.jsx'

// A line of text with links in it, to a button or to another place of the screen, like + Run in
// + Run starts the app: each link a Button of the link variant, which takes clicks but no focus,
// and the text around it selected like any other (see Selectable).
// parts: a string, in color, or { link, onPress }. align: left or center.
export function Sentence({ parts, color = theme.text.tertiary, align = 'left', inert = false }) {
    return (
        <Box justifyContent={align === 'center' ? 'center' : 'flex-start'} flexWrap="wrap">
            {parts.map((part, i) =>
                typeof part === 'string' ? (
                    <Selectable key={i} inert={inert} lines={[{ text: part, color }]} />
                ) : (
                    <Button
                        key={i}
                        label={part.link}
                        variant="link"
                        focusable={false}
                        inert={inert}
                        onPress={part.onPress}
                    />
                ),
            )}
        </Box>
    )
}
