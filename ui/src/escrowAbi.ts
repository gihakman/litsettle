// Minimal ABI surface the dApp needs from LitSettleEscrow.sol.
export const ESCROW_ABI = [
  {
    type: 'function',
    name: 'lock',
    stateMutability: 'payable',
    inputs: [
      { name: 'requestId', type: 'bytes32' },
      { name: 'provider', type: 'address' },
      { name: 'evaluator', type: 'address' },
      { name: 'fallbackEvaluator', type: 'address' },
      { name: 'specHash', type: 'bytes32' },
      { name: 'deadlineUnix', type: 'uint64' },
      { name: 'refundTimelockUnix', type: 'uint64' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'refund',
    stateMutability: 'nonpayable',
    inputs: [{ name: 'requestId', type: 'bytes32' }],
    outputs: [],
  },
  {
    type: 'function',
    name: 'stateOf',
    stateMutability: 'view',
    inputs: [{ name: 'requestId', type: 'bytes32' }],
    outputs: [{ name: '', type: 'uint8' }],
  },
  {
    type: 'event',
    name: 'Settled',
    inputs: [
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'provider', type: 'address', indexed: true },
      { name: 'client', type: 'address', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'specHash', type: 'bytes32', indexed: false },
      { name: 'stepsRoot', type: 'bytes32', indexed: false },
      { name: 'outputHash', type: 'bytes32', indexed: false },
      { name: 'receiptHash', type: 'bytes32', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'Refunded',
    inputs: [
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'client', type: 'address', indexed: true },
      { name: 'amount', type: 'uint256', indexed: false },
    ],
  },
  {
    type: 'event',
    name: 'Dishonored',
    inputs: [
      { name: 'requestId', type: 'bytes32', indexed: true },
      { name: 'provider', type: 'address', indexed: true },
      { name: 'client', type: 'address', indexed: false },
      { name: 'amount', type: 'uint256', indexed: false },
      { name: 'reasonHash', type: 'bytes32', indexed: false },
    ],
  },
] as const;
