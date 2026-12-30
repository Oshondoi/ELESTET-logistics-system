interface FbsWarehouseOption {
  value: string | number
  label: string
}

interface FbsWarehouseSelectProps {
  value: string | number
  options: FbsWarehouseOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  title?: string
  label?: string
}

export const FbsWarehouseSelect = ({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  label = 'На склад WB',
}: FbsWarehouseSelectProps) => (
  <label className="elestet-store">
    <span className="elestet-store-label">{label}</span>
    <select
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-label={ariaLabel}
      title={title}
      className="elestet-store-button"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>{option.label}</option>
      ))}
    </select>
  </label>
)
