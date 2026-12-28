import { Button, Flex, Text } from "@chakra-ui/react"
import { useTranslation } from "react-i18next"
import { useUiTranslation } from "../i18n/ui"

interface Props {
  loading: boolean
  failed: boolean
  hasRows: boolean
  refetch: () => Promise<void>
}

/** Keep the last usable rows visible when a background refresh fails. */
export function AddressBookReadStatus({ loading, failed, hasRows, refetch }: Props) {
  const uiText = useUiTranslation()
  const { t } = useTranslation("addressbook")
  if (loading && !hasRows) {
    return <Text role="status" fontSize="sm" color="var(--text-2)" py="8" textAlign="center">{t("loading")}</Text>
  }
  if (!failed) return null
  return (
    <Flex role="alert" align="center" justify="space-between" gap="2" mb="3">
      <Text fontSize="sm" color="var(--text-1)">{hasRows
        ? uiText("Couldn’t refresh the address book. Showing saved results.")
        : uiText("Couldn’t load the address book.")}</Text>
      <Button type="button" size="xs" variant="outline" disabled={loading} onClick={() => void refetch()}>{uiText("Retry")}</Button>
    </Flex>
  )
}
