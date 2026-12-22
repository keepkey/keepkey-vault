import { useState } from 'react'
import { Box, Button, Flex, Text } from '@chakra-ui/react'
import type { FileVaultAction, FileVaultResult } from '../../shared/file-vault'
import { useUiTranslation } from '../i18n/ui'
import { rpcRequest } from '../lib/rpc'

export function FileVaultView() {
  const uiText = useUiTranslation()
  const [action, setAction] = useState<FileVaultAction>()
  const [result, setResult] = useState<FileVaultResult>()
  const messages: Record<FileVaultResult, string> = {
    saved: uiText('Copy saved. The original file is unchanged.'),
    invalid: uiText('Check the file, its size, and the connected wallet. No copy was saved.'),
    exists: uiText('A file with this name already exists. Choose another folder.'),
    device: uiText('Connect and unlock the same physical KeepKey.'),
    busy: uiText('Finish the current request first.'),
    cancelled: uiText('Cancelled'),
    disabled: uiText('File vault is disabled.'),
    failed: uiText('Could not save the copy. Check the folder and try again.'),
  }
  const run = async (operation: FileVaultAction) => {
    if (action) return
    setAction(operation)
    setResult(undefined)
    try {
      setResult(await rpcRequest<FileVaultResult>('fileVault', { action: operation }, 300_000))
    } catch { setResult('failed') }
    finally { setAction(undefined) }
  }
  return <Box p="5" maxW="650px">
    <Text fontSize="lg" fontWeight="bold" mb="3">{uiText('File vault')}</Text>
    <Text color="kk.textSecondary" mb="2">{uiText('Choose one file up to 64 MiB, then choose a destination folder. Confirm on KeepKey and check both paths before saving.')}</Text>
    <Text color="kk.gold" mb="5">{uiText('Keep the original. Decryption requires the same wallet and creates a readable copy.')}</Text>
    <Flex gap="3" flexWrap="wrap">
      <Button disabled={!!action} onClick={() => run('encrypt')}>{uiText('Encrypt a file')}</Button>
      <Button variant="outline" disabled={!!action} onClick={() => run('decrypt')}>{uiText('Decrypt a copy')}</Button>
    </Flex>
    <Text role="status" mt="4">{action ? uiText('Follow the prompts on this computer and your KeepKey.') : result && messages[result]}</Text>
  </Box>
}
