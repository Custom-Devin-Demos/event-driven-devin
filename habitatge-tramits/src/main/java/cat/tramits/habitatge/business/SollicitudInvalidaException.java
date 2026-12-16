package cat.tramits.habitatge.business;

public class SollicitudInvalidaException extends RuntimeException {
    private final String camp;

    public SollicitudInvalidaException(String camp, String missatge) {
        super(missatge);
        this.camp = camp;
    }

    public String getCamp() { return camp; }
}
