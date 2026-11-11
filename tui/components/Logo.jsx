import { Box, Text } from "ink"
import { theme } from "../theme.js"

// The logo of uno, as in design/logo/logo.svg: a grid of 22×22 cells, each with its own colour of
// the gradient, a row each, without the cells that make the letters (------). Each cell of the
// terminal holds two of them (see Cells).
const CELLS = `
21e5fe 2ae3fd 38e3fe 40e2fd 51e5ff 5be4fe 6be3ff 72e2fe 7be3ff 81e4fe 8de4fd 95e4fe 9ce6ff a6e3fe ace4fd b6e5fe bee4fd cae5ff cce3fe d5e3fe dde4ff e3e4fd
20dcfe 2cddff 35ddff 44ddff 51ddff 5cddff 69dcfe 74ddff 7addfe 83ddfe 8eddfe 96defe 9bddfd a6dfff acdefd b6dfff beddfe c8dcfe ceddfe d9ddff dcddff e6dcff
21d5ff 2ad5fd 35d7ff 43d4fe 50d7ff 5cd5fe 6bd6ff 72d4fe 7cd6fe 83d7fd 8dd6fd 97d5fe a0d6ff a4d4fd aed7fe b8d7ff bfd4fd c8d6ff cfd6ff d6d7fd ded5fe e4d7ff
22cdfe 2ccdff 38cdff 42ceff 4fcdff 5ccefe 6bcefe 72cefe 7dcefe 84cffe 8ecfff 94cffd 9dcefd a5cfff b0d0fe b6d0fd becffe c5cdfd cdd1ff d8ceff dfcefd e2cffe
20c6fe 27c7fe 36c5fd 41c6fd 50c6ff 5dc8ff 6bc5ff 71c7fe 7ac7fe 83c6fe 8cc7fe 94c6fe 9dc8fe a7c7ff adc6fd b6c7ff bdc6fc c5c5fe cfc6fe d6c7fe dcc6fd e2c7fd
22beff 2cbeff 37befe 43beff 50beff 5ebeff 6bbeff 72befd 7bc1ff 81c0fe 8ebfff 94befe 9dc0fd a8c0ff afbffe b7bffe bebffe c7bdfc cebdfe d5bffd dfbefe e4befd
22b5fe 2cb4fd 34b6fe 44b6ff 51b5fe 5eb6ff 6cb7ff 74b6fd 7ab6fe 85b6fe 8bb6fe 93b7fe 9eb5fd a6b6fc aeb7fd b6b6fc beb7fe c7b7fe cdb6fd d7b6ff deb7ff e4b6fc
21adfe 2baeff 35aefe 42adfe 4facff 5eadfe 69aeff 73aefe 7aaeff 83aefe 8caffe 94adfd 9eaffe a7aefe b0aefe b6affd bfaefe c6aefd cfadfe d7adfe ddadfd e4aefe
22a6ff 2aa4fe 37a4fe 41a5fd 4fa5fd 5ca5ff 6aa5fe 73a5fe 7aa5fe 84a6fe 8ca7ff 94a6fe 9ca6fd a6a6fd aea6ff b6a5fe bfa5fd c8a7fe cea6fe d7a5ff dda4fd e5a6fe
1f9dff 2d9cff 369dfe 419cff ------ 5e9bff 6d9cff ------ 7a9dfe ------ ------ ------ ------ a69dff ------ ------ ------ ------ cf9cff d69dff dd9bff e39cff
2194ff 2a94fd 3494ff 4193ff ------ 5d95ff 6993fe ------ 7b94fd ------ 8a94fe 9495fd ------ a795ff ------ b694fd be94ff ------ ce93fe d894ff de93fe e593ff
208cff 2d8afd 358bff 458bff ------ 5e8bff 6b8cff ------ 7c8bff ------ 8c8bfd 948dff ------ a88cff ------ b78dff be8bfe ------ d18cff d78bff de8bff e38cfe
2283ff 2b82ff 3783ff 4283ff ------ 5c84ff 6b84ff ------ 7a84fe ------ 8c83ff 9684ff ------ a585ff ------ b583fe c084ff ------ ce83fe d783ff df84ff e482fe
207bff 2e7bff 367bff 447aff ------ ------ ------ ------ 7b7cff ------ 8c7bfe 947cfe ------ a57bfd ------ ------ ------ ------ ce7bff d67afd dd7afd e379fc
2072ff 2c74ff 3572ff 4072fe 5072ff 5e72ff 6a73ff 7273fd 7b73ff 8272fe 8b72fe 9573fe 9f74ff a674ff ad73ff b673ff be71fd c672fe ce73ff d573ff dd72ff e573ff
2169ff 2c6aff 356afd 456aff 506afe 5d6bff 6a6aff 736afe 7b6bff 866bff 8d6cff 966aff 9e6aff a76aff ad6cff b66afe bf69ff c76aff cf6bff d66afe e06aff e56aff
205bfe 2c5dff 375bfe 425dff 4f5bfe 5c5cff 6a5dfe 725dfe 7a5dfe 845dff 8d5dff 955dfe 9d5dfe a55dfe ae5dfe b75cfe bd5dff c65dff cd5cff d35cfe de5cfe e45dfe
1f4ffe 2b4eff 374fff 424ffe 4f4dff 5e4fff 6a4dfd 734dff 7b4efd 844ffe 8e4dfe 954fff 9d4fff a54dfd af4efe b74efe bf4eff c64eff ce4dff d44dfc dd4eff e44dfd
2140fe 2c41ff 3640fe 4240fe 4f40ff 5d40ff 6941ff 7242ff 7c41fe 8340ff 8c40fe 9641fd 9e42fe a742fd ad3ffd b941ff be42ff c742fe d03ffd d542ff dd41fe e540fe
2135ff 2b36ff 3735ff 4234ff 4f35fd 5f35ff 6934fe 7436ff 7a36ff 8434fe 8c34fd 9334ff 9e35fe a535ff ad33fc b636ff be34fe c535fe cf35ff d535fd de34ff e633ff
222bfe 2c29fe 342bfd 432aff 5029fe 5d2bfd 6b2bfe 722aff 7b2afe 8529ff 8c2afd 952afd 9d2bfd a62bff ad29fe b62bfe bf2bff c929fe d029fe d62cfe db29fe e429fe
2321ff 2c21ff 3920ff 4021ff 5020ff 5c21ff 6b20ff 7222ff 7c20fe 8420ff 8d20ff 9721ff 9e1ffe a622ff b021ff b621fe be20fe c81ffe ce22fe d421fd dd20ff e420ff
`

// The letters alone, as the SVG keeps them in a hidden layer, with the colours of the gradient
// where they are: 14×5 cells.
const LETTERS = `
4f9dfd ------ ------ 739cfe ------ 849dfd 8b9efe 959cfe 9e9eff ------ ad9dff b59efe bf9dff c79cff
4f94ff ------ ------ 7396ff ------ 8495ff ------ ------ 9d95fe ------ ae94fe ------ ------ c894ff
4f8aff ------ ------ 738bfe ------ 838cff ------ ------ 9e8bff ------ ae8dff ------ ------ c78bff
4f84ff ------ ------ 7283ff ------ 8482fd ------ ------ 9d83fe ------ ae83ff ------ ------ c884ff
4f7aff 5e7bfe 697aff 717aff ------ 847afd ------ ------ 9d7cff ------ ae7cff b67bfe bf7aff c77bff
`

// The cells of a table as rows of colours, null where there is none.
const parse = (table) =>
    table
        .trim()
        .split("\n")
        .map((row) => row.split(" ").map((cell) => (cell === "------" ? null : `#${cell}`)))

const GRID = parse(CELLS)
// An empty row above the letters, which are 5 cells high, centres them in 3 rows.
const LETTERS_GRID = [Array(14).fill(null), ...parse(LETTERS)]

export const LOGO_SIZE = { columns: GRID[0].length, rows: GRID.length / 2 }

// The logo, square: 22 columns and 11 rows.
export const Logo = () => <Cells grid={GRID} />

// The letters, for the header: 14 columns and 3 rows.
export const Letters = () => <Cells grid={LETTERS_GRID} />

// A cell of the terminal is about twice as tall as wide, so each one holds two cells of a grid
// with an even number of rows, one on top of the other, as ▀ in the colour of the top one over the
// colour of the bottom one, which makes them square.
function Cells({ grid }) {
    return (
        <Box flexDirection="column" flexShrink={0}>
            {Array.from({ length: grid.length / 2 }, (_, y) => (
                <Text key={y} wrap="truncate">
                    {grid[2 * y].map((top, x) => (
                        <Text key={x} color={top ?? theme.bg.page} backgroundColor={grid[2 * y + 1][x] ?? theme.bg.page}>
                            ▀
                        </Text>
                    ))}
                </Text>
            ))}
        </Box>
    )
}
