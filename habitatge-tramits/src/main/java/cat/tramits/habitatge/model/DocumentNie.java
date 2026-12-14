package cat.tramits.habitatge.model;

/** NIE (persones estrangeres): X/Y/Z + 7 xifres + lletra i numero de suport del certificat o TIE. */
public class DocumentNie {
    private String numero;
    private String numeroSuport;

    public String getNumero() { return numero; }
    public void setNumero(String numero) { this.numero = numero; }
    public String getNumeroSuport() { return numeroSuport; }
    public void setNumeroSuport(String numeroSuport) { this.numeroSuport = numeroSuport; }
}
