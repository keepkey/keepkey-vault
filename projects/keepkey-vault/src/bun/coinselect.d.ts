// coinselect 3.x ships CommonJS without declarations. In a fee-only result the
// available inputs did not cover the selected outputs and the network fee.
declare module 'coinselect' {
  export type Output = { address?: string; script?: Uint8Array; value?: number }
  export type Selection<Input> = {
    inputs?: Input[]
    outputs?: Array<Output & { value: number }>
    fee: number
  }
  export default function select<Input extends { value: number }>(
    inputs: Input[], outputs: Output[], feeRate: number,
  ): Selection<Input>
}

declare module 'coinselect/split' {
  export { default } from 'coinselect'
}

declare module 'coinselect/utils' {
  export function transactionBytes(inputs: unknown[], outputs: unknown[]): number
}
