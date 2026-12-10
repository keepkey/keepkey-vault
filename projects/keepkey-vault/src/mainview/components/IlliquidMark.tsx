import { Box } from "@chakra-ui/react"
import { FaExclamationCircle } from "react-icons/fa"
import { useTranslation } from "react-i18next"
import type { TokenBalance } from "../../shared/types"

/** A thin-market token's value (owner 11-30): shown as "≈ $X" with a red "!"
 *  whose hover says illiquid; never counted in a total (its balanceUsd stays 0).
 *  Covers the legacy illiquid flag and the gateway's 'indicative' price state. */
export function illiquidValue(tok: Pick<TokenBalance, 'illiquid' | 'indicativeValueUsd' | 'priceState'>): number | null {
	return (tok.illiquid || tok.priceState === 'indicative') && (tok.indicativeValueUsd ?? 0) > 0 ? tok.indicativeValueUsd! : null
}

/** The value cell of a token with no price (gateway 'unpriced', or a failed lookup). */
export function NoPrice() {
	const { t } = useTranslation("asset")
	return <>{t("noPrice")}</>
}

export function IlliquidMark() {
	const { t } = useTranslation("asset")
	return <Box as={FaExclamationCircle} display="inline-block" verticalAlign="middle" ml="1" fontSize="10px" color="red.400" title={t("illiquidHint")} aria-label={t("illiquidHint")} />
}
