import { Box } from "@chakra-ui/react"
import { FaExclamationCircle } from "react-icons/fa"
import { useTranslation } from "react-i18next"
import type { TokenBalance } from "../../shared/types"

/** A thin-market token's value (owner 11-30): shown with a red "!" whose hover
 *  says illiquid; never counted in a total (its balanceUsd stays 0). */
export function illiquidValue(tok: Pick<TokenBalance, 'illiquid' | 'indicativeValueUsd'>): number | null {
	return tok.illiquid && (tok.indicativeValueUsd ?? 0) > 0 ? tok.indicativeValueUsd! : null
}

export function IlliquidMark() {
	const { t } = useTranslation("asset")
	return <Box as={FaExclamationCircle} display="inline-block" verticalAlign="middle" ml="1" fontSize="10px" color="red.400" title={t("illiquidHint")} aria-label={t("illiquidHint")} />
}
