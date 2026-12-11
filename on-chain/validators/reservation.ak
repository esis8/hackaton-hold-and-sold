use aiken/builtin
use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash, sha2_256}
use aiken/interval.{Finite, Interval}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Input, OutputReference, Transaction}
use contracts_library/settings/types as settings_types
use contracts_library/settings/utils.{get_settings_datum}

pub type FeeTerms {
  fee_lovelace: Int,
  platform_key: VerificationKeyHash,
}

pub type ReservationSettings {
  terms: FeeTerms,
}

pub type Reservation {
  offer_id: ByteArray,
  seed_ref: OutputReference,
  buyer: Address,
  seller: Address,
  principal_lovelace: Int,
  fee_lovelace: Int,
  platform_key: VerificationKeyHash,
  deadline_ms: Int,
}

pub type MarkerAction {
  Mint(OutputReference)
  Burn
}

pub type CloseAction {
  Release
  Refund
}

pub type Payout {
  reservation: OutputReference,
  role: Int,
}

pub fn marker_name(seed: OutputReference) -> AssetName {
  sha2_256(builtin.serialise_data(seed))
}

fn read_terms(tx: Transaction, policy: PolicyId, name: AssetName) -> FeeTerms {
  let nft_reference = list.expect_find(
    tx.reference_inputs,
    fn(input) { assets.has_nft_strict(input.output.value, policy, name) },
  )
  expect nft_reference.output.address.payment_credential == Script(policy)
  expect config: ReservationSettings = get_settings_datum(tx, policy, name).current
  config.terms
}

fn present_interval(range: Interval) -> Bool {
  expect Finite(lower) = range.lower_bound.bound_type
  expect Finite(upper) = range.upper_bound.bound_type
  lower < upper
}

fn require_buyer(tx: Transaction, buyer: Address) -> Bool {
  expect VerificationKey(buyer_key) = buyer.payment_credential
  list.has(tx.extra_signatories, buyer_key)
}

fn script_inputs(tx: Transaction, policy: PolicyId) -> List<Input> {
  list.filter(
    tx.inputs,
    fn(input) { input.output.address == address.from_script(policy) },
  )
}

fn exact_payout(
  tx: Transaction,
  reservation: OutputReference,
  role: Int,
  target: Address,
  lovelace: Int,
) -> Bool {
  let tag: Data = Payout { reservation, role }
  expect [output] = list.filter(
    tx.outputs,
    fn(out) { out.datum == InlineDatum(tag) },
  )
  output.address == target && output.value == assets.from_lovelace(lovelace)
}

fn terms_are_valid(reservation: Reservation) -> Bool {
  expect VerificationKey(_) = reservation.seller.payment_credential
  and {
    builtin.length_of_bytearray(reservation.offer_id) == 32,
    builtin.length_of_bytearray(reservation.platform_key) == 28,
    reservation.fee_lovelace > 0,
    reservation.principal_lovelace > reservation.fee_lovelace,
  }
}

fn reserved_value(reservation: Reservation, policy: PolicyId) -> assets.Assets {
  assets.from_lovelace(reservation.principal_lovelace)
    |> assets.add(policy, marker_name(reservation.seed_ref), 1)
}

validator hold_and_sold(settings_policy: PolicyId, settings_name: AssetName) {
  mint(action: MarkerAction, policy: PolicyId, tx: Transaction) {
    expect [Pair(token_name, quantity)] = tx.mint
      |> assets.tokens(policy)
      |> dict.to_pairs()
    when action is {
      Mint(seed_ref) -> {
        expect Some(seed) = transaction.find_input(tx.inputs, seed_ref)
        expect [output] = list.filter(
          tx.outputs,
          fn(out) { out.address == address.from_script(policy) },
        )
        expect InlineDatum(datum) = output.datum
        expect reservation: Reservation = datum
        let terms = read_terms(tx, settings_policy, settings_name)
        and {
          quantity == 1,
          token_name == marker_name(seed_ref),
          reservation.seed_ref == seed_ref,
          seed.output.address.payment_credential == reservation.buyer.payment_credential,
          require_buyer(tx, reservation.buyer),
          terms_are_valid(reservation),
          reservation.fee_lovelace == terms.fee_lovelace,
          reservation.platform_key == terms.platform_key,
          present_interval(tx.validity_range),
          interval.is_entirely_before(
            tx.validity_range,
            reservation.deadline_ms,
          ),
          output.value == reserved_value(reservation, policy),
        }
      }
      Burn -> {
        expect [input] = script_inputs(tx, policy)
        quantity == -1 && assets.quantity_of(
          input.output.value,
          policy,
          token_name,
        ) == 1
      }
    }
  }

  spend(
    datum: Option<Reservation>,
    action: CloseAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(reservation) = datum
    expect Some(input) = transaction.find_input(tx.inputs, own_ref)
    expect Script(policy) = input.output.address.payment_credential
    expect [only_input] = script_inputs(tx, policy)
    expect [Pair(token_name, quantity)] = tx.mint
      |> assets.tokens(policy)
      |> dict.to_pairs()
    and {
      only_input.output_reference == own_ref,
      token_name == marker_name(reservation.seed_ref),
      quantity == -1,
      input.output.value == reserved_value(reservation, policy),
      terms_are_valid(reservation),
      require_buyer(tx, reservation.buyer),
      present_interval(tx.validity_range),
      when action is {
        Release -> and {
            interval.is_entirely_before(
              tx.validity_range,
              reservation.deadline_ms,
            ),
            exact_payout(
              tx,
              own_ref,
              0,
              reservation.seller,
              reservation.principal_lovelace - reservation.fee_lovelace,
            ),
            exact_payout(
              tx,
              own_ref,
              1,
              address.from_verification_key(reservation.platform_key),
              reservation.fee_lovelace,
            ),
          }
        Refund -> {
          expect Finite(lower) = tx.validity_range.lower_bound.bound_type
          lower >= reservation.deadline_ms && exact_payout(
            tx,
            own_ref,
            2,
            reservation.buyer,
            reservation.principal_lovelace,
          )
        }
      },
    }
  }

  else(_) {
    fail
  }
}

const example_policy =
  #"11111111111111111111111111111111111111111111111111111111"

const settings_policy =
  #"22222222222222222222222222222222222222222222222222222222"

const buyer_key = #"33333333333333333333333333333333333333333333333333333333"

const seller_key = #"44444444444444444444444444444444444444444444444444444444"

const platform_a = #"55555555555555555555555555555555555555555555555555555555"

const platform_b = #"66666666666666666666666666666666666666666666666666666666"

const settings_name = "settings"

const principal = 30_000_000

const cutoff = 10_000

fn ref(id: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"abababababababababababababababababababababababababababababababab",
    output_index: id,
  }
}

fn window(from: Int, to: Int) -> Interval {
  Interval {
    lower_bound: interval.IntervalBound {
      bound_type: Finite(from),
      is_inclusive: True,
    },
    upper_bound: interval.IntervalBound {
      bound_type: Finite(to),
      is_inclusive: False,
    },
  }
}

fn reservation(fee: Int, platform: VerificationKeyHash) -> Reservation {
  Reservation {
    offer_id: #"7777777777777777777777777777777777777777777777777777777777777777",
    seed_ref: ref(0),
    buyer: address.from_verification_key(buyer_key),
    seller: address.from_verification_key(seller_key),
    principal_lovelace: principal,
    fee_lovelace: fee,
    platform_key: platform,
    deadline_ms: cutoff,
  }
}

fn reference_settings(
  policy: PolicyId,
  fee: Int,
  platform: VerificationKeyHash,
) -> Input {
  let current: Data = ReservationSettings {
    terms: FeeTerms { fee_lovelace: fee, platform_key: platform },
  }
  Input {
    output_reference: ref(2),
    output: transaction.Output {
      address: address.from_script(policy),
      value: assets.from_lovelace(2_000_000)
        |> assets.add(policy, settings_name, 1),
      datum: InlineDatum(
        settings_types.SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn reserve_output(data: Reservation) -> transaction.Output {
  transaction.Output {
    address: address.from_script(example_policy),
    value: reserved_value(data, example_policy),
    datum: InlineDatum(data),
    reference_script: None,
  }
}

fn create_tx(data: Reservation, config: Input) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: data.seed_ref,
        output: transaction.Output {
          address: data.buyer,
          value: assets.from_lovelace(35_000_000),
          datum: transaction.NoDatum,
          reference_script: None,
        },
      },
    ],
    reference_inputs: [config],
    outputs: [reserve_output(data)],
    extra_signatories: [buyer_key],
    mint: assets.from_asset(example_policy, marker_name(data.seed_ref), 1),
    validity_range: window(8_000, cutoff),
  }
}

fn check_mint(tx: Transaction) -> Bool {
  hold_and_sold.mint(
    settings_policy,
    settings_name,
    Mint(ref(0)),
    example_policy,
    tx,
  )
}

fn payout(target: Address, lovelace: Int, role: Int) -> transaction.Output {
  transaction.Output {
    address: target,
    value: assets.from_lovelace(lovelace),
    datum: InlineDatum(Payout { reservation: ref(1), role }),
    reference_script: None,
  }
}

fn close_tx(
  data: Reservation,
  range: Interval,
  outputs: List<transaction.Output>,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [Input { output_reference: ref(1), output: reserve_output(data) }],
    outputs,
    extra_signatories: [buyer_key],
    mint: assets.from_asset(example_policy, marker_name(data.seed_ref), -1),
    validity_range: range,
  }
}

fn sale(data: Reservation, range: Interval) -> Transaction {
  close_tx(
    data,
    range,
    [
      payout(data.seller, data.principal_lovelace - data.fee_lovelace, 0),
      payout(
        address.from_verification_key(data.platform_key),
        data.fee_lovelace,
        1,
      ),
    ],
  )
}

fn refund(data: Reservation, range: Interval) -> Transaction {
  close_tx(data, range, [payout(data.buyer, data.principal_lovelace, 2)])
}

fn check_close(data: Reservation, action: CloseAction, tx: Transaction) -> Bool {
  hold_and_sold.mint(settings_policy, settings_name, Burn, example_policy, tx) && hold_and_sold.spend(
    settings_policy,
    settings_name,
    Some(data),
    action,
    ref(1),
    tx,
  )
}

test creates_reservations_under_settings_a_and_b() {
  check_mint(
    create_tx(
      reservation(2_000_000, platform_a),
      reference_settings(settings_policy, 2_000_000, platform_a),
    ),
  ) && check_mint(
    create_tx(
      reservation(3_000_000, platform_b),
      reference_settings(settings_policy, 3_000_000, platform_b),
    ),
  )
}

test rejects_wrong_settings_identity() fail {
  check_mint(
    create_tx(
      reservation(2_000_000, platform_a),
      reference_settings(example_policy, 2_000_000, platform_a),
    ),
  )
}

test rejects_previous_fee_for_new_reserve() fail {
  check_mint(
    create_tx(
      reservation(2_000_000, platform_b),
      reference_settings(settings_policy, 3_000_000, platform_b),
    ),
  )
}

test rejects_previous_recipient_for_new_reserve() fail {
  check_mint(
    create_tx(
      reservation(3_000_000, platform_a),
      reference_settings(settings_policy, 3_000_000, platform_b),
    ),
  )
}

test rejects_missing_seed() fail {
  let data = reservation(2_000_000, platform_a)
  let tx = create_tx(
    data,
    reference_settings(settings_policy, 2_000_000, platform_a),
  )
  check_mint(Transaction { ..tx, inputs: [] })
}

test rejects_two_reservation_outputs() fail {
  let data = reservation(2_000_000, platform_a)
  let tx = create_tx(
    data,
    reference_settings(settings_policy, 2_000_000, platform_a),
  )
  check_mint(
    Transaction { ..tx, outputs: [reserve_output(data), reserve_output(data)] },
  )
}

test releases_before_cutoff_using_terms_from_a() {
  let data = reservation(2_000_000, platform_a)
  check_close(data, Release, sale(data, window(9_000, cutoff)))
}

test refunds_at_cutoff_without_settings() {
  let data = reservation(3_000_000, platform_b)
  check_close(data, Refund, refund(data, window(cutoff, 11_000)))
}

test rejects_seller_only_authorization() fail {
  let data = reservation(2_000_000, platform_a)
  let tx = sale(data, window(9_000, cutoff))
  check_close(
    data,
    Release,
    Transaction { ..tx, extra_signatories: [seller_key] },
  )
}

test rejects_wrong_release_destination() fail {
  let data = reservation(2_000_000, platform_a)
  let outputs = [
    payout(data.buyer, 28_000_000, 0),
    payout(address.from_verification_key(platform_a), 2_000_000, 1),
  ]
  check_close(data, Release, close_tx(data, window(9_000, cutoff), outputs))
}

test rejects_deducting_fee_from_refund() fail {
  let data = reservation(3_000_000, platform_b)
  check_close(
    data,
    Refund,
    close_tx(
      data,
      window(cutoff, 11_000),
      [payout(data.buyer, principal - 300_000, 2)],
    ),
  )
}

test rejects_crossing_cutoff_for_release() fail {
  let data = reservation(2_000_000, platform_a)
  check_close(data, Release, sale(data, window(9_000, 11_000)))
}

test rejects_crossing_cutoff_for_refund() fail {
  let data = reservation(3_000_000, platform_b)
  check_close(data, Refund, refund(data, window(9_000, 11_000)))
}
